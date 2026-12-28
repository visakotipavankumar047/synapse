# Synapse AI engine

The service turns session transcripts into decision records, builds embeddings
for search, and measures retrieval quality. Each request supplies its input.
Rust owns SQLite, so callers can store the results returned by Python.

## File layout

| File | Responsibility |
| --- | --- |
| `main.py` | FastAPI startup, routes, and HTTP errors |
| `models.py` | Pydantic request and response models, including input limits |
| `functions.py` | Redaction, decision extraction, chunking, ranking, and evaluation |
| `connectors.py` | Environment settings, OpenAI client, cost estimation, and Rust health requests |
| `mcp_server.py` | Existing stdio and authenticated HTTP entry points for the `synapse_health` tool |

For an extraction request, FastAPI validates the transcript with `models.py`.
`functions.py` redacts common credential patterns and numbers the messages.
`connectors.py` requests structured output from OpenAI, then `functions.py`
maps the evidence numbers back to local message IDs for the response.

## Run locally

From `services/ai-engine`:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

Open [the API docs](http://127.0.0.1:8000/docs) to view schemas and try requests.
The Python service reads the shared `services/.env` first, then its optional
`services/ai-engine/.env` overrides. Process environment variables take
priority. Set `OPENAI_API_KEY` in the shared file or in the shell for
OpenAI-backed operations. Health, keyword search, and evaluation work without
a key.

OpenAI-backed operations send redacted text to OpenAI. Use only data you are
authorized to send. The redaction rules cover common credential formats and
assignments. Review sensitive material before submitting it. Response
generation uses `store=false`.

`SYNAPSE_AI_BUDGET_USD` is optional. It rejects requests whose estimated cost
exceeds the configured amount. It checks a single request and uses byte-based
token estimates and standard model prices. Provider billing is authoritative.
With a budget set, use `gpt-6.1-terra` or `gpt-6-luna` for extraction and
`text-embedding-3-small` or `text-embedding-3-large` for embeddings.
The [OpenAI model pages](https://developers.openai.com/api/docs/models)
document current rate and model details.

## API

| Route | Behavior |
| --- | --- |
| `GET /health` | Liveness check used by Rust and Compose |
| `POST /extraction` | Summarize a transcript and return decisions with source message IDs |
| `POST /embeddings` | Embed a batch of texts in input order |
| `POST /index` | Split supplied documents into overlapping chunks and return them with embeddings and source IDs |
| `POST /search` | Rank supplied documents with keyword, semantic, or hybrid search |
| `POST /evaluation` | Calculate mean Precision@K, Recall@K, Hit Rate@K, and MRR@K from ranked IDs and labels |

Keyword search is the default. Semantic search ranks by cosine similarity.
Hybrid search combines keyword and semantic ranks using reciprocal rank
fusion. Pass documents from `/index` into the search request to reuse their
vectors. For documents without vectors, semantic and hybrid search embed them
alongside the query. Reindex if the stored model or vector dimensions differ.
Search returns chunk IDs and source IDs, so a caller can link results to the
original documents.

### Try without OpenAI

```sh
curl -fsS http://127.0.0.1:8000/search \
  -H 'Content-Type: application/json' \
  -d '{"query":"SQLite WAL","documents":[{"id":"storage","text":"SQLite with WAL keeps the database local."}]}'

curl -fsS http://127.0.0.1:8000/evaluation \
  -H 'Content-Type: application/json' \
  -d '{"k":2,"cases":[{"expected_ids":["storage"],"ranked_ids":["other","storage"]}]}'
```

### Try decision extraction with OpenAI configured

```sh
curl -fsS http://127.0.0.1:8000/extraction \
  -H 'Content-Type: application/json' \
  -d '{"session_id":"demo","messages":[{"id":"m1","role":"user","content":"Use SQLite for local storage because it avoids a separate database service."}]}'
```

## Tests

```sh
.venv/bin/python -m unittest discover -s tests -v
```

The tests use a mocked OpenAI HTTP transport. They run with synthetic input
and do not require a key or spend credits.
