"""Input and output contracts shared by the routes and processing functions."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Identifier = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1600)]
VectorValue = Annotated[float, Field(ge=-1, le=1, allow_inf_nan=False)]
SearchMode = Literal["keyword", "semantic", "hybrid"]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


def require_unique(ids: list[str]) -> None:
    if len(ids) != len(set(ids)):
        raise ValueError("IDs must be unique within the request.")


class Message(Contract):
    id: Identifier
    role: Literal["user", "assistant", "tool", "system", "developer"]
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]


class ExtractionRequest(Contract):
    session_id: Identifier
    messages: list[Message] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def validate_messages(self):
        require_unique([message.id for message in self.messages])
        if sum(len(message.content) for message in self.messages) > 32000:
            raise ValueError("The transcript can contain at most 32,000 characters per request.")
        return self


class ModelDecision(Contract):
    """The shape OpenAI returns. Local IDs are attached after extraction."""

    title: str
    rationale: str
    alternatives: list[str]
    message_numbers: list[int]


class ModelExtraction(Contract):
    summary: str
    decisions: list[ModelDecision]


class Decision(Contract):
    title: str
    rationale: str
    alternatives: list[str]
    evidence_message_ids: list[str]


class ExtractionResult(Contract):
    session_id: str
    model: str
    summary: str
    decisions: list[Decision]


class EmbeddingRequest(Contract):
    texts: list[ShortText] = Field(min_length=1, max_length=32)


class Embedding(Contract):
    model: Identifier
    values: list[VectorValue] = Field(min_length=1, max_length=4096)


class EmbeddingResult(Contract):
    embeddings: list[Embedding]


class SourceDocument(Contract):
    id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    title: Title | None = None
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]


class SearchDocument(Contract):
    id: Identifier
    source_id: Identifier | None = None
    title: Title | None = None
    text: ShortText
    embedding: Embedding | None = None


class IndexRequest(Contract):
    documents: list[SourceDocument] = Field(min_length=1, max_length=5)

    @model_validator(mode="after")
    def validate_documents(self):
        require_unique([document.id for document in self.documents])
        return self


class IndexResult(Contract):
    documents: list[SearchDocument]


class SearchRequest(Contract):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    documents: list[SearchDocument] = Field(min_length=1, max_length=40)
    mode: SearchMode = "keyword"
    limit: int = Field(default=5, ge=1, le=20)

    @model_validator(mode="after")
    def validate_documents(self):
        require_unique([document.id for document in self.documents])
        return self


class SearchHit(Contract):
    id: str
    source_id: str | None
    title: str | None
    text: str
    score: float


class SearchResult(Contract):
    mode: SearchMode
    embedding_model: str | None = None
    hits: list[SearchHit]


class EvaluationCase(Contract):
    expected_ids: list[Identifier] = Field(min_length=1, max_length=100)
    ranked_ids: list[Identifier] = Field(max_length=100)

    @model_validator(mode="after")
    def validate_ids(self):
        require_unique(self.expected_ids)
        require_unique(self.ranked_ids)
        return self


class EvaluationRequest(Contract):
    k: int = Field(default=5, ge=1, le=100)
    cases: list[EvaluationCase] = Field(min_length=1, max_length=100)


class EvaluationResult(Contract):
    k: int
    case_count: int
    precision_at_k: float
    recall_at_k: float
    hit_rate_at_k: float
    mrr_at_k: float
