"""Redact, extract, chunk, rank, and evaluate engineering context."""

import math
import re
from collections import Counter

from connectors import OpenAIConnector, ServiceError
from models import (
    Decision,
    Embedding,
    EvaluationRequest,
    EvaluationResult,
    ExtractionRequest,
    ExtractionResult,
    IndexRequest,
    IndexResult,
    SearchDocument,
    SearchHit,
    SearchRequest,
    SearchResult,
)

SECRET_PATTERNS = (
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----", re.DOTALL),
    re.compile(r"(?i)\bbearer\s+[a-z0-9._~+/=-]+"),
    re.compile(r"\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{16})\b"),
    re.compile(
        r"""(?i)(\b[\w-]*(?:api[_-]?key|access[_-]?token|password|secret)[\w-]*["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)"""
    ),
)
WORDS = re.compile(r"[\w]+")
CHUNK_SIZE = 1500
CHUNK_OVERLAP = 150


def redact(text: str) -> str:
    for pattern in SECRET_PATTERNS[:-1]:
        text = pattern.sub("[REDACTED]", text)
    return SECRET_PATTERNS[-1].sub(r"\1[REDACTED]", text)


async def extract_decisions(request: ExtractionRequest, connector: OpenAIConnector) -> ExtractionResult:
    messages = [
        {"number": number, "role": message.role, "content": redact(message.content)}
        for number, message in enumerate(request.messages, start=1)
    ]
    result = await connector.extract(messages)
    if not result.summary.strip() or len(result.decisions) > 8:
        raise ServiceError(502, "OpenAI returned an invalid extraction.")

    decisions = []
    for decision in result.decisions:
        numbers = list(dict.fromkeys(decision.message_numbers))
        if (
            not decision.title.strip()
            or not decision.rationale.strip()
            or not numbers
            or any(not 1 <= number <= len(request.messages) for number in numbers)
        ):
            raise ServiceError(502, "An extracted decision lacks valid source evidence.")
        decisions.append(Decision(
            title=redact(decision.title),
            rationale=redact(decision.rationale),
            alternatives=[redact(item) for item in decision.alternatives],
            evidence_message_ids=[request.messages[number - 1].id for number in numbers],
        ))
    return ExtractionResult(
        session_id=request.session_id,
        model=connector.settings.generation_model,
        summary=redact(result.summary),
        decisions=decisions,
    )


def chunk_text(text: str) -> list[str]:
    chunks = []
    start = 0
    while start < len(text):
        end = min(start + CHUNK_SIZE, len(text))
        if end < len(text):
            boundary = max(
                text.rfind(" ", end - CHUNK_OVERLAP, end),
                text.rfind("\n", end - CHUNK_OVERLAP, end),
            )
            if boundary > start:
                end = boundary
        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if end == len(text):
            break
        start = end - CHUNK_OVERLAP
    return chunks


def document_text(document: SearchDocument) -> str:
    return f"{document.title}\n{document.text}" if document.title else document.text


async def index_documents(request: IndexRequest, connector: OpenAIConnector) -> IndexResult:
    chunks = []
    for document in request.documents:
        title = redact(document.title)[:120] if document.title else None
        for number, chunk in enumerate(chunk_text(redact(document.text)), start=1):
            chunks.append(SearchDocument(
                id=f"{document.id}:chunk:{number}",
                source_id=document.id,
                title=title,
                text=chunk,
            ))

    if len(chunks) > 40:
        raise ServiceError(422, "Indexing produced more than 40 chunks. Submit a smaller batch.")

    # Return artifacts to the caller that owns storage.
    vectors = await connector.embed([document_text(chunk) for chunk in chunks])
    return IndexResult(documents=[
        chunk.model_copy(update={"embedding": vector})
        for chunk, vector in zip(chunks, vectors, strict=True)
    ])


def cosine(left: Embedding, right: Embedding) -> float:
    if left.model != right.model or len(left.values) != len(right.values):
        raise ServiceError(
            422, "Stored embeddings must match the query model and dimensions. Reindex these documents."
        )
    magnitude = math.hypot(*left.values) * math.hypot(*right.values)
    if magnitude == 0:
        raise ServiceError(422, "Stored embeddings must have a nonzero magnitude.")
    return math.fsum(a * b for a, b in zip(left.values, right.values, strict=True)) / magnitude


def keyword_scores(query: str, documents: list[SearchDocument]) -> dict[str, float]:
    query_words = set(WORDS.findall(query.casefold()))
    if not query_words:
        return {}

    counts = [Counter(WORDS.findall(document_text(document).casefold())) for document in documents]
    weights = {
        word: math.log1p((len(counts) - frequency + 0.5) / (frequency + 0.5))
        for word in query_words
        if (frequency := sum(word in document for document in counts))
    }
    scores = {}
    for document, words in zip(documents, counts, strict=True):
        score = math.fsum(weight * words[word] / (words[word] + 1) for word, weight in weights.items())
        if score > 0:
            scores[document.id] = score
    return scores


def ranked_ids(scores: dict[str, float]) -> list[str]:
    return sorted(scores, key=lambda key: (-scores[key], key))


async def search_documents(request: SearchRequest, connector: OpenAIConnector) -> SearchResult:
    query = redact(request.query)
    documents = request.documents
    keyword = keyword_scores(query, documents) if request.mode != "semantic" else {}
    scores = keyword
    model = None
    if request.mode != "keyword":
        if any(
            document.embedding is not None and document.embedding.model != connector.settings.embedding_model
            for document in documents
        ):
            raise ServiceError(422, "Stored embeddings use a different model. Reindex these documents.")
        unindexed = [document for document in documents if document.embedding is None]
        query_vector, *document_vectors = await connector.embed([
            query, *(redact(document_text(document)) for document in unindexed)
        ])
        generated = dict(zip((document.id for document in unindexed), document_vectors, strict=True))
        semantic = {
            document.id: cosine(query_vector, document.embedding or generated[document.id])
            for document in documents
        }
        model = query_vector.model
        scores = semantic
        if request.mode == "hybrid":
            # Reciprocal rank fusion combines ranks without equating keyword and cosine scales.
            scores = {}
            for ranking in (ranked_ids(keyword), ranked_ids(semantic)):
                for position, key in enumerate(ranking, start=1):
                    scores[key] = scores.get(key, 0.0) + 1 / (60 + position)

    by_id = {document.id: document for document in documents}
    return SearchResult(
        mode=request.mode,
        embedding_model=model,
        hits=[
            SearchHit(
                **by_id[key].model_dump(exclude={"embedding"}),
                score=round(scores[key], 8),
            )
            for key in ranked_ids(scores)[:request.limit]
        ],
    )


def evaluate_rankings(request: EvaluationRequest) -> EvaluationResult:
    precision, recall, hit_rate, reciprocal_rank = 0.0, 0.0, 0.0, 0.0
    for case in request.cases:
        expected = set(case.expected_ids)
        positions = [
            position for position, key in enumerate(case.ranked_ids[:request.k], start=1)
            if key in expected
        ]
        precision += len(positions) / request.k
        recall += len(positions) / len(expected)
        if positions:
            hit_rate += 1
            reciprocal_rank += 1 / positions[0]

    count = len(request.cases)
    return EvaluationResult(
        k=request.k,
        case_count=count,
        precision_at_k=precision / count,
        recall_at_k=recall / count,
        hit_rate_at_k=hit_rate / count,
        mrr_at_k=reciprocal_rank / count,
    )
