# Synapse Rust API

Rust accepts normalized sessions, owns SQLite, and calls the Python AI engine.
The API binds to `127.0.0.1:8080` locally. The Docker deployment keeps it on
the private Compose network. The dashboard still uses its sample records.

## Follow a request through the code

| File | Responsibility |
| --- | --- |
| `src/main.rs` | Load config, initialize SQLite and the AI connector, and start Axum |
| `src/routes.rs` | Validate HTTP input and coordinate session import, extraction, and search |
| `src/ai.rs` | Send bounded requests to the configured Python service |
| `src/state.rs` | Share the connector and run synchronous SQLite work off Tokio's async threads |
| `src/error.rs` | Turn request, storage, and upstream failures into HTTP errors |
| `../core/src/models.rs` | Define shared session and extraction records |
| `../storage/src/schema.rs` and `../storage/src/sessions.rs` | Define the schema and run parameterized SQLite queries |

For extraction, Rust loads the saved transcript, sends it to Python, checks
the returned evidence IDs, and saves the result in SQLite. A repeat request
returns the stored result. A failed AI request leaves the session available
for another attempt. The schema adds a records table alongside existing
source identities. An identity can receive its full transcript on first import.

## Run locally

Start Python as described in the [AI engine guide](../../services/ai-engine/README.md).
Then run from the repository root:

```sh
cargo run --locked -p synapse-api
curl -fsS http://127.0.0.1:8080/ai/health
```

`DATABASE_PATH` defaults to `data/synapse.db`, and `SYNAPSE_AI_URL` defaults
to `http://127.0.0.1:8000`. Configure OpenAI credentials on the Python service
for extraction, embeddings, and semantic or hybrid search.

## Endpoints

| Route | Purpose |
| --- | --- |
| `GET /health`, `GET /ai/health` | Rust liveness and Python connectivity |
| `POST /sessions` | Import a normalized transcript from `codex`, `gemini`, or `antigravity`. Returns HTTP 201 on creation, 200 on identical retry, and 409 if a different transcript uses that identity. |
| `GET /sessions`, `GET /sessions/{id}` | List sessions or read a session with its original messages and saved extraction |
| `POST /sessions/{id}/extract` | Extract and save evidence-linked decisions for a stored session |
| `GET /decisions` | List saved decisions with their source session UUIDs |
| `GET /projects`, `GET /analytics` | Read counts derived from SQLite |
| `POST /search` | Search stored sessions using the Python ranker |
| `POST /ai/{operation}` | Forward `extraction`, `embeddings`, `index`, `search`, or `evaluation` to Python using its original request schema |

Session and decision listings support `project`, `source`, `limit`, and
`offset`. The list default is 20 results, with a maximum of 100 per request.

Stored search defaults to keyword mode. It sends excerpts of up to 40 recent
matching sessions to Python and reports `sessions_considered` and
`more_sessions`. A `project` or `source` filter narrows the candidates. Select
`semantic` or `hybrid` explicitly to use embeddings. In those modes, the Python
service redacts common credential patterns before sending text to OpenAI.
AI proxy routes return results directly. To persist an extraction, use the
stored-session extraction route.

## Try a session

```sh
curl -fsS http://127.0.0.1:8080/sessions \
  -H 'Content-Type: application/json' \
  -d '{"source":"codex","external_id":"demo-1","project":"synapse","title":"Choose SQLite","messages":[{"id":"m1","role":"user","content":"Use SQLite with WAL for local storage."}]}'

curl -fsS http://127.0.0.1:8080/search \
  -H 'Content-Type: application/json' \
  -d '{"query":"SQLite WAL","project":"synapse"}'
```

To extract decisions, substitute the `id` returned by the import into
`curl -fsS -X POST http://127.0.0.1:8080/sessions/<id>/extract`.

Keep the API on loopback or a trusted private network. Imported transcript
content is stored in SQLite. Use only files you are authorized to import and
redact sensitive content before sharing database copies.
