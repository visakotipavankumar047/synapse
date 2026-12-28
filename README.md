# Synapse

<p align="center">
  <img src="https://img.shields.io/badge/Rust-000000?style=for-the-badge&logo=rust&logoColor=white" alt="Rust" />
  <img src="https://img.shields.io/badge/Axum-000000?style=for-the-badge&logo=rust&logoColor=white" alt="Axum" />
  <img src="https://img.shields.io/badge/Python-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python" />
  <img src="https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/Next.js-000000?style=for-the-badge&logo=next.js&logoColor=white" alt="Next.js" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React" />
  <img src="https://img.shields.io/badge/SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white" alt="SQLite" />
  <img src="https://img.shields.io/badge/OpenAI-412991?style=for-the-badge&logo=openai&logoColor=white" alt="OpenAI" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker" />
</p>

Synapse is a local-first dashboard that collects your coding-agent sessions (**Codex**, **Gemini CLI**, and **Antigravity**), saves them in a single SQLite database on your computer, tracks **5-hour and weekly model usage limits**, and lets you search past work and extract engineering decisions.

---

## Table of Contents

- [How It Works (Plain English)](#how-it-works-plain-english)
- [Architecture Diagrams](#architecture-diagrams)
- [What Each Language Does](#what-each-language-does)
- [Every Rust File & Function](#every-rust-file--function)
- [Every Python File & Function](#every-python-file--function)
- [Every Web API & Dashboard File](#every-web-api--dashboard-file)
- [Database Tables (SQLite)](#database-tables-sqlite)
- [HTTP API Reference (Rust `:8080` & Web `/api/*`)](#http-api-reference)
- [Python AI Engine Routes (`:8000`)](#python-ai-engine-routes-8000)
- [Architecture Q&A (Why This Stack?)](#architecture-qa-why-this-stack)
- [Glossary (Non-Coder Friendly)](#glossary-non-coder-friendly)
- [How to Run It](#how-to-run-it)
- [Connect a computer to the hosted dashboard](#connect-a-computer-to-the-hosted-dashboard)
- [Deploy Synapse](#deploy-synapse)
- [Troubleshooting](#troubleshooting)

---

## How It Works (Plain English)

Think of Synapse like a **library with three rooms**:

1. **The Front Desk (Next.js / TypeScript — `apps/web/`)**
   This is the website you open in your browser. It shows your sessions, projects, search bar, decisions, and sidebar usage meters. It never talks directly to the database — it always asks the Rust API.
2. **The Manager & Vault (Rust — `crates/`)**
   This is the core server. When it starts (and when you open the Overview page), it automatically scans your computer for Codex, Gemini CLI, and Antigravity session files, checks your quota limits (`agy usage --json` + Codex logs), and saves everything safely into a local SQLite file (`data/synapse.db`).
3. **The Analyst (Python — `services/ai-engine/`)**
   This service reads long conversations, hides secrets (like API keys and passwords), pulls out key engineering decisions with OpenAI, and ranks search results by meaning or keyword.

If something isn't automatically picked up, you can also add a session manually on the **Integrations** page (`POST /api/sessions`).

---

## Architecture Diagrams

### System Overview

```mermaid
flowchart LR
    subgraph Local["Your Computer"]
        Codex["Codex Logs (~/.codex/sessions)"]
        AG["Antigravity Logs (~/.gemini/antigravity/brain)"]
        AGY["Antigravity CLI (agy usage --json)"]
    end

    subgraph Web["Frontend (apps/web)"]
        UI["Next.js Dashboard"]
        Proxy["/api/[...path] Proxy"]
    end

    subgraph Rust["Backend (crates/)"]
        API["synapse-api (Axum :8080)"]
        Ingest["synapse-ingestion"]
        Store["synapse-storage"]
        DB[("SQLite (data/synapse.db)")]
    end

    subgraph Py["AI Service (services/ai-engine)"]
        AI["FastAPI (:8000)"]
        MCP["mcp_server.py"]
        OAI["OpenAI API"]
    end

    Codex --> Ingest
    AG --> Ingest
    AGY --> Ingest
    Ingest --> API
    UI --> Proxy
    Proxy --> API
    API --> Store
    Store --> DB
    API --> AI
    AI --> OAI
    MCP --> API
```

### Automatic Sync Flow (No Manual Commands Required)

```mermaid
sequenceDiagram
    participant User as Browser (Overview)
    participant Web as Next.js Proxy
    participant API as Rust API (:8080)
    participant Disk as Local Logs & agy CLI
    participant DB as SQLite

    API->>Disk: Background sync on startup
    Disk-->>API: Sessions + tokens + 5h/weekly limits
    API->>DB: Save sessions & replace model_usage

    User->>Web: Opens /
    Web->>API: POST /sync
    API-->>Web: 202 Accepted (instant, no timeout)
    API->>Disk: Runs background sync (if not already running)
    Web->>API: GET /analytics, /sessions, /projects, /usage
    API->>DB: Reads live rows
    DB-->>User: Dashboard + Sidebar limits render
```

### Project Layout

```text
synapse/
├── apps/web/               # Next.js dashboard + server-side API proxy
├── crates/
│   ├── core/               # Shared data shapes (Session, Decision, ModelUsage)
│   ├── ingestion/          # Reads Codex, Gemini CLI, and Antigravity recordings and usage
│   ├── storage/            # SQLite schema and read/write queries
│   ├── api/                # HTTP server connecting UI, SQLite, and Python AI
│   └── cli/                # Optional command-line tool (`synapse-cli sync`)
├── services/ai-engine/     # Python FastAPI service + MCP server
├── data/synapse.db         # Local SQLite database file
└── scripts/dev.mjs         # Starts the local dev stack
```

---

## What Each Language Does

| Language | Role in plain English | Main folders | Key things it builds |
|---|---|---|---|
| **Rust** | Fast, safe backend manager & file scanner | `crates/` | Web API, SQLite database layer, local log reader, CLI tool |
| **Python** | AI brain & text analyzer | `services/ai-engine/` | Secret redaction, decision extraction, embeddings, search ranking, MCP |
| **TypeScript / React** | Website you click around in | `apps/web/` | Pages, charts, filters, sidebar quota bars, API proxy |
| **SQL** | Blueprint & queries for stored data | `crates/storage/src/` | Tables for sessions, extracted decisions, and model usage |

---

## Every Rust File & Function

### `crates/core/` — Shared Data Shapes
Think of this crate as the **dictionary** that all other Rust crates agree on.

- **`crates/core/src/lib.rs`**
  - Exports the `models` module so other crates can import it.
- **`crates/core/src/models.rs`**
  - `Source` — Enum of supported agents (`Codex`, `Gemini`, `Antigravity`). `as_str()` converts it to lowercase text for SQLite/JSON.
  - `Role` — Message sender type (`User`, `Assistant`, `Tool`, `System`, `Developer`).
  - `Message` — One message in a session (`id`, `role`, `content`).
  - `NewSession` — Incoming session payload before saving. `validate()` trims text and enforces safe length limits (max 100 messages, 8,000 chars each, 32,000 chars total).
  - `SessionSummary` / `Session` — Stored session metadata and full transcript + optional AI extraction.
  - `Decision` / `Extraction` / `SavedDecision` — Extracted engineering decisions and their evidence message IDs.
  - `Project` / `Analytics` — Summary counts returned to the dashboard.
  - `RateLimitWindow` — Holds one quota window (`window_minutes`, `used_percent`, `remaining_percent`, `resets_at`).
  - `ModelUsage` / `UsageReport` — Per-model token totals (`5h`, `7d`, `total`, input/cached/output) plus 5h and weekly limits.

### `crates/ingestion/` — Local File Scanner & Quota Reader
Think of this crate as the **mail carrier** that gathers logs from your computer.

- **`crates/ingestion/src/lib.rs`**
  - `default_codex_dir()` / `default_antigravity_dir()` — Locate `~/.codex/sessions` and `~/.gemini/antigravity/brain`.
  - `discover(filter, codex_dir, antigravity_dir, project_filter)` — Walks both folders and returns every valid `NewSession`.
  - `parse_codex_file(path)` — Reads a Codex `.jsonl` log, pulls `session_meta` (ID and project folder), skips noisy system prompts, and keeps user/assistant messages.
  - `parse_antigravity_file(path)` — Reads an Antigravity `transcript.jsonl`, strips `<USER_REQUEST>` wrapper tags, infers the project name from `/Projects/<name>`, and keeps user/assistant messages.
  - `build_session(...)` — Picks a clean title from the first user message, deduplicates message IDs, and caps size so imports never fail validation.
  - `extract_content_text(...)`, `strip_user_request_tags(...)`, `project_from_path(...)`, `infer_project_from_text(...)`, `first_line_truncated(...)`, `truncate_chars(...)` — Small text cleanup helpers.
- **`crates/ingestion/src/usage.rs`**
  - `discover_usage(filter, codex_dir, antigravity_dir, now_secs)` — Aggregates real token counts (`5h`, `7d`, `total`) per model across Codex, Gemini CLI, and Antigravity.
  - `scan_codex_usage(...)` — Reads `token_usage_record` for per-model tokens and `event_msg.token_count.rate_limits` for Codex's 5h/weekly remaining %.
  - `scan_antigravity_usage(...)` — Reads `PLANNER_RESPONSE` token fields (`input_tokens`, `cache_read_tokens`, `output_tokens`).
  - `fetch_agy_limits()` — Runs `agy usage --json` with a **10-second timeout** (kills the process if it hangs so sync never stalls).
  - `parse_agy_usage_json(raw)` — Turns `agy`'s JSON into `primary_limit` (`5h`) and `secondary_limit` (`weekly`).
  - `parse_limit_window(...)`, `read_i64(...)`, `parse_rfc3339_secs(...)` — Safe number and timestamp parsing helpers.

### `crates/storage/` — SQLite Database Layer
Think of this crate as the **filing cabinet** with safe locks so data is never corrupted.

- **`crates/storage/src/lib.rs`**
  - `open_database(path)` — Opens SQLite, enables WAL mode (fast concurrent reads), enables foreign keys, sets a 5-second busy timeout, and runs the schema migration.
- **`crates/storage/src/schema.rs`**
  - `SCHEMA` — SQL definition for `sessions`, `session_records`, indexes, and `model_usage`.
- **`crates/storage/src/sessions.rs`**
  - `Repository::open(path)` — Creates the repository wrapper around the SQLite connection.
  - `import(input)` — Saves a session inside a transaction. Returns `Created`, `Existing` (exact duplicate, safe to replay), or `Conflict` (same ID, different content).
  - `get(id)` — Loads one full session with messages and extracted decisions.
  - `list(filter)` / `search_candidates(filter)` — Paginated queries filtered by optional `project` and `source`.
  - `store_extraction(extraction)` — Saves AI extraction JSON onto an existing session row (only if not already extracted).
  - `projects(source)` — Groups sessions and decision counts by project name, optionally filtered by `codex`, `gemini`, or `antigravity`.
  - `decisions(filter)` — Flattens extracted decisions out of JSON inside SQLite.
  - `analytics()` — Returns workspace totals across all projects and providers.
  - `replace_usage(models)` / `usage()` — Atomically refreshes and reads the `model_usage` snapshot.
  - `read_id`, `read_summary`, `read_session`, `read_limit_window`, `decode_json` — Row-to-struct converters.

### `crates/api/` — HTTP Server
Think of this crate as the **switchboard** connecting the website, database, and AI service.

- **`crates/api/src/main.rs`**
  - Sets up logging, opens SQLite (`DATABASE_PATH`, default `data/synapse.db`), configures `AiEngine` (`SYNAPSE_AI_URL`, default `http://127.0.0.1:8000`), kicks off an initial background `sync_local()`, binds to `SYNAPSE_API_BIND` (default `127.0.0.1:8080`), and handles graceful shutdown on Ctrl-C / SIGTERM.
- **`crates/api/src/state.rs`**
  - `AppState` — Shares the SQLite repository (`Arc<Mutex<Repository>>`), `AiEngine`, and extraction lock across requests.
  - `database(operation)` — Runs blocking SQLite work on Tokio's blocking thread pool so HTTP requests stay fast.
- **`crates/api/src/error.rs`**
  - `ApiError` — Clean JSON error formatter (implements `Debug` and `IntoResponse`) so raw database/internal stack traces never leak to clients.
- **`crates/api/src/ai.rs`**
  - `AiEngine::new(base)` — Validates the Python service URL and builds a restricted HTTP client (no redirects, no proxy, max 4 concurrent calls).
  - `healthy()` — Calls Python `GET /health`.
  - `post(path, body)` — Safely forwards JSON requests with an 8 MB response limit and clear timeout/error mapping.
- **`crates/api/src/routes.rs`**
  - `router(state)` — Registers all HTTP routes (see [HTTP API Reference](#http-api-reference)).
  - `health` / `ai_health` — Service health checks.
  - `import_session` / `list_sessions` / `get_session` — Session CRUD.
  - `extract_session` — Sends a session's messages to Python `/extraction`, verifies every decision references a real message ID, and saves it to SQLite.
  - `projects` — Lists projects with optional `?source=` filter.
  - `decisions` / `analytics` — Knowledge and dashboard metrics.
  - `get_usage` / `save_usage` — Reads and updates per-model token usage & limits.
  - `sync_local(state)` — Runs full local discovery + usage scan and writes to SQLite.
  - `sync_endpoint` — Non-blocking `POST /sync` that returns `202 Accepted` immediately while `sync_local()` runs in the background (guarded by `SYNC_RUNNING` `AtomicBool`).
  - `search` — Pulls up to 40 candidate sessions from SQLite and ranks them via Python `/search`.

### `crates/cli/` — Command-Line Tool (Optional)
- **`crates/cli/src/main.rs`**
  - `synapse-cli sync` — Optional manual CLI command with flags `--api-url`, `--source`, `--project`, `--codex-dir`, and `--antigravity-dir`. Sends discovered sessions to `/sessions` and token usage to `/usage`.

---

## Every Python File & Function

All Python code lives in `services/ai-engine/`.

- **`main.py`** — FastAPI web app entry point.
  - `create_app(settings, client)` — Sets up OpenAI client lifecycle, error handlers, and all routes (`/health`, `/extraction`, `/embeddings`, `/index`, `/search`, `/evaluation`).
- **`connectors.py`** — Settings and outbound OpenAI calls.
  - `Settings.from_env()` — Reads `OPENAI_API_KEY`, model names, and optional per-request budget (`SYNAPSE_AI_BUDGET_USD`) from env / `.env`.
  - `rust_health()` — Checks Rust API `/health` and `/ai/health` (used by MCP).
  - `OpenAIConnector::require_client()` — Returns `503` if `OPENAI_API_KEY` is not configured.
  - `check_budget(...)` — Stops a request (`429`) before calling OpenAI if the estimated cost exceeds your budget.
  - `extract(transcript)` — Asks OpenAI to summarize a session and return structured decisions.
  - `embed(texts)` — Generates numeric embedding vectors for semantic search.
  - `provider_error(error)` — Maps timeouts, rate limits, and API errors to clean HTTP status codes.
- **`functions.py`** — Core text processing & math.
  - `redact(text)` — Masks private keys, Bearer tokens, OpenAI/GitHub/AWS keys, and `password=` / `secret=` values with `[REDACTED]`.
  - `extract_decisions(request, connector)` — Redacts messages, calls OpenAI, verifies every decision has valid evidence message numbers, and re-redacts output.
  - `chunk_text(text)` — Splits long text into overlapping 1,500-char chunks so sentences aren't cut in half.
  - `index_documents(request, connector)` — Chunks and embeds documents for callers to store.
  - `cosine(left, right)` — Measures how similar two embedding vectors are in meaning.
  - `keyword_scores(query, documents)` — BM25-style keyword matching score.
  - `search_documents(request, connector)` — Supports `keyword`, `semantic`, and `hybrid` (Reciprocal Rank Fusion) search.
  - `evaluate_rankings(request)` — Computes retrieval quality metrics (`precision@k`, `recall@k`, `hit_rate@k`, `MRR@k`).
- **`models.py`** — Pydantic input/output contracts.
  - Strict validation models (`Message`, `ExtractionRequest`, `ExtractionResult`, `Decision`, `EmbeddingRequest`, `EmbeddingResult`, `IndexRequest`, `IndexResult`, `SearchRequest`, `SearchResult`, `EvaluationRequest`, `EvaluationResult`). Rejects unknown fields and duplicate IDs.
- **`mcp_server.py`** — Model Context Protocol (MCP) server.
  - Exposes the `synapse_health` tool over stdio (default) or bearer-authenticated HTTP (`--http`, requires `SYNAPSE_MCP_TOKEN`).
- **`import_agents.py`** — Optional helper script to import sessions via the external `nessie` CLI (`--workspace`, `--dry-run`).
- **`tests/test_service.py`** — Automated unit tests using a mocked OpenAI HTTP transport (no real API charges).

---

## Every Web API & Dashboard File

All frontend code lives in `apps/web/`.

### Server-Side API Routes (`apps/web/app/api/`)
- **`app/api/health/route.ts`**
  - `GET /api/health` — Checks both the Rust API (`/health`) and Python AI engine (`/ai/health`) and returns `{ api: boolean, ai: boolean }`.
- **`app/api/[...path]/route.ts`**
  - `GET` / `POST /api/*` — Forwards requests for `sessions`, `projects`, `decisions`, `analytics`, `usage`, `sync`, `search`, and `ai` to `SYNAPSE_API_URL` (default `http://127.0.0.1:8080`). Returns `502` JSON if the Rust API is down. Keeps the backend URL private on the server.

### Shared Client Utilities (`apps/web/lib/`)
- **`lib/api.ts`** — TypeScript mirrors of every Rust struct (`Source`, `SessionSummary`, `Session`, `Decision`, `SavedDecision`, `Project`, `Analytics`, `RateLimitWindow`, `ModelUsage`, `UsageReport`, `SearchResponse`), `apiFetch<T>()`, and date/compact-number/chart helpers (`formatDate`, `formatTime`, `compact`, `activityFor`, `decisionAnchor`).
- **`lib/utils.ts`** — CSS class-name merge helper.

### Dashboard Components (`apps/web/components/dashboard/`)
- **`shell.tsx`**
  - `DashboardShell` — Shared sidebar, breadcrumbs, `⌘K` search shortcut, and header.
  - `SidebarUsage` — Live sidebar card showing **Codex**, **Gemini CLI**, and **Antigravity** 5h/7d token totals plus **5h & Weekly limit progress bars** (`% left` / `% used`).
- **`shared.tsx`**
  - Reusable UI blocks: `PageTitle`, `ProviderLabel`, `AnalysisLabel`, `PanelTitle`, `Empty`, `SessionTable`, `ViewLink`, `ImportLink`, `SessionStats`.
- **`activity.tsx`**
  - `DashboardActivity` — Powers both **Overview** (`/`) and **Analytics** (`/analytics`). Triggers background `POST /api/sync` on Overview load, then renders metric cards, daily activity bar chart, agent breakdown, **Model usage & limits** table, project usage table, recent sessions, and recent decisions.
- **`sessions.tsx`**
  - `Sessions` — Searchable, paginated session list filtered by text, agent (`source`), project, and analysis status. Reads initial `?project=` and `?source=` URL params.
- **`knowledge.tsx`**
  - `Knowledge` — Switch between expandable **Decisions** list and a **Decision graph** linking project → decision → source session.
- **`search.tsx`**
  - `WorkspaceSearch` — Calls `POST /api/search` with `keyword`, `semantic`, or `hybrid` modes.
- **`integrations.tsx`**
  - `Integrations` — Shows recorded counts per provider, a real manual import form (`POST /api/sessions`), live service health, and copyable MCP command.
- **`service-status.tsx`**
  - `ServiceStatus` — Live status indicator for the Rust API and Python AI engine with a manual Refresh button.

### Pages (`apps/web/app/(dashboard)/`)
- `layout.tsx` — Wraps `DashboardShell` in `<Suspense>` for Next.js 16 Cache Components compatibility.
- `page.tsx` & `overview/page.tsx` — Render `DashboardActivity` (Overview).
- `analytics/page.tsx` — Renders `DashboardActivity` with `analytics={true}`.
- `sessions/page.tsx` — Renders `Sessions`.
- `sessions/[id]/page.tsx` — Loads a single session by UUID, shows its full message transcript, summary, extracted decisions, and an **Extract decisions** button (`POST /api/sessions/{id}/extract`).
- `projects/page.tsx` — Lists projects with filter tabs: **All agents**, **Codex**, **Gemini CLI**, **Antigravity** (calls `GET /api/projects?source=...`).
- `knowledge/page.tsx` — Renders `Knowledge`.
- `search/page.tsx` — Renders `WorkspaceSearch`.
- `integrations/page.tsx` — Renders `Integrations`.

---

## Database Tables (SQLite)

Stored locally in `data/synapse.db` with WAL mode enabled:

| Table | Purpose | Key columns |
|---|---|---|
| `sessions` | Tracks unique source IDs to prevent duplicate imports | `source`, `external_id` |
| `session_records` | Full imported conversations and extracted AI JSON | `id`, `source`, `external_id`, `project`, `title`, `imported_at`, `messages`, `extraction` |
| `model_usage` | Latest per-model token totals and 5h/weekly quota snapshot | `source`, `model`, `input_tokens`, `cached_tokens`, `output_tokens`, `total_tokens`, `tokens_5h`, `tokens_7d`, `primary_*`, `secondary_*`, `plan_type` |

---

## HTTP API Reference

All routes are served by `synapse-api` (`:8080`) and proxied by Next.js under `/api/*`.

| Method & Path | What it does |
|---|---|
| `GET /health` | Rust API health check |
| `GET /ai/health` | Python AI engine health check |
| `GET /sessions` | List sessions (`?project=`, `?source=`, `?limit=`, `?offset=`) |
| `POST /sessions` | Import a session manually (idempotent by `source` + `external_id`) |
| `GET /sessions/{id}` | Get one full session by UUID |
| `POST /sessions/{id}/extract` | Extract summary & decisions using Python AI + OpenAI |
| `GET /projects` | List projects (`?source=codex\|gemini\|antigravity`) |
| `GET /decisions` | List extracted decisions (`?project=`, `?source=`, `?limit=`, `?offset=`) |
| `GET /analytics` | Aggregate workspace counts |
| `GET /usage` | Read per-model token totals & 5h/weekly limits |
| `POST /usage` | Replace stored `model_usage` snapshot |
| `POST /sync` | Trigger non-blocking background sync (`202 Accepted`) |
| `POST /search` | Search sessions (`keyword`, `semantic`, or `hybrid`) |
| `POST /ai/{operation}` | Direct proxy to Python AI (`extraction`, `embeddings`, `index`, `search`, `evaluation`) |

---

## Python AI Engine Routes (`:8000`)

The Python service (`services/ai-engine/main.py`) runs on port `8000`. In normal use you don't call it directly — the Rust API (`:8080`) calls it for you, enforces size/concurrency limits (max 4 concurrent calls, 8 MB response cap), and saves results in SQLite.

### How the AI Engine Works (Step by Step)

```mermaid
flowchart TD
    In["Incoming text or chat messages"] --> Redact["1. Secret Redaction (masks keys & passwords)"]
    Redact --> Route{"2. Which route?"}
    Route -->|/extraction| Budget1["Check USD budget"] --> OAI1["OpenAI extracts summary + decisions"] --> Verify["Verify every decision cites a real message"]
    Route -->|/embeddings| Budget2["Check USD budget"] --> OAI2["OpenAI turns text into number lists (vectors)"]
    Route -->|/index| Chunk["Split long text into 1,500-char chunks"] --> OAI2
    Route -->|/search| Mode{"Mode?"}
    Mode -->|keyword| BM25["Score by exact word matches"]
    Mode -->|semantic| Cos["Compare meaning using cosine similarity"]
    Mode -->|hybrid| RRF["Blend keyword + semantic ranks (RRF)"]
    Route -->|/evaluation| Metrics["Compute precision@k, recall@k, hit rate, MRR"]
```

### Every Python Route Explained

| Method & Path | What it takes (input) | What it does in plain English | What it returns (output) | Works without `OPENAI_API_KEY`? |
|---|---|---|---|---|
| `GET /health` | Nothing | Tells Rust/Docker whether the Python service is alive | `{ "service": "synapse-ai-engine", "status": "running" }` | Yes |
| `POST /extraction` | `session_id` + list of `messages` (max 100 messages, 32,000 chars total) | Hides secrets, asks OpenAI to summarize the session and pull out up to **8 engineering decisions** (each with rationale, alternatives, and proof message IDs) | `ExtractionResult` (`session_id`, `model`, `summary`, `decisions[]`) | No (`503`) |
| `POST /embeddings` | `texts` (1 to 32 short strings, max 1,600 chars each) | Turns text into lists of numbers ("embeddings") that represent **meaning**, so similar ideas have close numbers | `EmbeddingResult` (one vector per input text, in the same order) | No (`503`) |
| `POST /index` | `documents` (1 to 5 items, max 8,000 chars each) | Cuts long docs into overlapping **1,500-character chunks** (max 40 chunks total), hides secrets, and embeds each chunk so the caller can store them | `IndexResult` (chunked documents with their embedding vectors) | No (`503`) |
| `POST /search` | `query` + up to 40 `documents` + `mode` (`keyword`, `semantic`, or `hybrid`) + `limit` (1–20) | Finds the best matching documents: exact words (`keyword`), meaning (`semantic`), or a blend of both (`hybrid` via Reciprocal Rank Fusion) | `SearchResult` (ranked `hits[]` with `score` and `embedding_model`) | `keyword`: Yes · `semantic`/`hybrid`: No (`503`) |
| `POST /evaluation` | `cases[]` (expected IDs vs ranked IDs) + `k` | Grades how good your search ranking is (no AI call, pure math) | `precision_at_k`, `recall_at_k`, `hit_rate_at_k`, `mrr_at_k` | Yes |

### Safety & Cost Protections Built Into the AI Engine

- **Automatic secret masking (`redact`)** — Before anything is sent to OpenAI, regex rules replace private keys, `Bearer` tokens, OpenAI keys (`sk-...`), GitHub tokens (`ghp_...`), AWS keys (`AKIA...`), and `password=` / `secret=` values with `[REDACTED]`.
- **Per-request budget guard (`SYNAPSE_AI_BUDGET_USD`)** — Estimates cost before calling OpenAI; if it's over your cap, it stops immediately with HTTP `429`.
- **No OpenAI retention (`store=False`)** — Extraction calls explicitly tell OpenAI not to store transcripts.
- **Proof check** — Any extracted decision that doesn't cite a real message ID from the transcript is rejected with HTTP `502`.
- **Strict input contracts** — Pydantic models reject unknown fields, duplicate IDs, oversized payloads (`422`).
- **Clear error codes** — `422` invalid input · `429` budget or rate limit reached · `502` bad OpenAI response · `503` missing `OPENAI_API_KEY` · `504` OpenAI timeout.

### AI Engine Environment Variables (`services/ai-engine/.env`)

| Variable | Required? | Default | What it controls |
|---|---|---|---|
| `OPENAI_API_KEY` | For AI routes | *(none)* | Enables `/extraction`, `/embeddings`, `/index`, and semantic/hybrid `/search` |
| `OPENAI_GENERATION_MODEL` | No | `gpt-6.1-terra` | Model used for `/extraction` |
| `OPENAI_EMBEDDING_MODEL` | No | `text-embedding-3-small` | Model used for embeddings & semantic search |
| `SYNAPSE_AI_BUDGET_USD` | No | *(unlimited)* | Max estimated USD allowed per OpenAI request |
| `SYNAPSE_MCP_TOKEN` | Only for `mcp_server.py --http` | *(none)* | Bearer token required to call the MCP HTTP server |

---

## Architecture Q&A (Why This Stack?)

These are the real engineering trade-offs behind Synapse — why this split exists, what was intentionally *not* added yet, and how each piece scales when usage grows.

### Q: Why not build the entire backend in FastAPI (Python)?
**A:** FastAPI is great for AI orchestration, embeddings, and evaluation, so Python *owns* that layer. Putting the entire backend in Python would give up the main strengths we need in the hot path:
- **Safe, fast local ingestion** — scanning hundreds of multi-megabyte JSONL transcripts, parsing lines, bounding sizes, and spawning CLI subprocesses with strict timeouts is faster, more memory-predictable, and easier to keep bug-free in Rust.
- **Single-writer storage safety** — Rust's type system and ownership rules (`Arc<Mutex<Repository>>` + `spawn_blocking` + SQLite WAL) prevent accidental concurrent write bugs and keep the HTTP event loop non-blocking without GIL contention.
- **Clear failure isolation** — If the Python AI service is down, busy, or missing an API key, the Rust API still serves sessions, projects, analytics, local sync, and quota limits without crashing.

### Q: Why not build the entire backend in TypeScript (Next.js API routes / Node.js)?
**A:** TypeScript is ideal for the UI and thin server-side proxy (`/api/*`), so Next.js owns presentation and browser security. It is a weaker fit for the core engine here:
- **Predictable memory & CPU** — parsing large log files, deduplicating sessions, and running background syncs on Node's single-threaded event loop risks blocking UI requests and spiking garbage-collection pauses.
- **Compile-time data guarantees** — Rust catches missing enum variants (`Source`), invalid states, and error-handling gaps at compile time rather than in production.
- **Reusable core library** — `synapse-core`, `synapse-ingestion`, and `synapse-storage` are shared by both `synapse-api` and `synapse-cli` with zero duplication and a tiny standalone binary footprint.

### Q: Why local SQLite (`rusqlite`) instead of Postgres or a cloud database?
**A:** For a local-first tool where one developer's machine is the source of truth, a separate database server is pure operational tax:
- **Zero setup** — `npm run dev` creates `data/synapse.db` automatically with WAL mode and foreign keys enabled. No Docker Postgres container, no connection pools, no credentials to leak.
- **Fast enough by a wide margin** — SQLite easily handles tens of thousands of local sessions, JSON queries (`json_each`, `json_array_length`), and sub-millisecond reads on local disk.
- **Atomic & portable** — Transactions (`TransactionBehavior::Immediate`) protect imports and `model_usage` snapshots from partial writes, and the entire database is one file you can back up or inspect directly.
- **Clean upgrade path** — All SQL lives behind `crates/storage`, which is where a migration to hosted storage would start.

### Q: Why not run a heavy local vector database on day 1?
**A:** Running Qdrant, Milvus, or Chroma locally adds another daemon, memory overhead, and index-sync bugs before you actually have the data volume that needs approximate nearest-neighbor (ANN) indexing:
- **Exact math beats premature infra** — For searching recent candidate sessions (up to 40–100 documents per query), exact cosine similarity + BM25-style keyword scoring blended with Reciprocal Rank Fusion (RRF) gives accurate hybrid results in milliseconds with zero extra infrastructure.
- **Storage ownership stays simple** — The Python AI engine is stateless: `/index` chunks and embeds documents and returns vectors to the caller instead of secretly owning a second database that can drift out of sync with SQLite.
- **Easy migration when scale demands it** — Once a workspace crosses tens of thousands of chunks, plug in `sqlite-vec` or `pgvector` behind the same `/index` and `/search` contract.

### Q: Why OpenAI API instead of a local LLM?
**A:** A Founding Engineer optimizes for shipping reliable product value fast without burning hardware budget or weeks on model ops:
- **Structured output reliability** — Extraction requires strict schema adherence (decisions, rationale, alternatives, and exact evidence message IDs). OpenAI's structured output (`responses.parse`) meets that bar out of the box across laptops that don't have a 24 GB+ GPU.
- **Low, bounded cost** — Every call goes through automatic secret redaction, `store=False`, and an explicit per-request budget cap (`SYNAPSE_AI_BUDGET_USD`), so costs stay predictable and transcripts aren't retained.
- **Swappable provider boundary** — All outbound LLM calls live in one file (`services/ai-engine/connectors.py`). Switching to a local model (Ollama/vLLM) or another vendor later only changes that connector, while keeping the Rust API, SQLite schema, and UI completely untouched.

### Summary: What This Demonstrates
Each choice follows one rule: **use the right tool where it actually pays off, and avoid infrastructure you haven't earned yet.** Rust protects data integrity and local I/O, Python delivers fast AI iteration with strict safety/cost guards, TypeScript powers a clean UI, SQLite removes database ops on day 1, and clean contracts make every layer replaceable when scale requires it.

---

## Glossary (Non-Coder Friendly)

| Term | Plain-English Meaning |
|---|---|
| **API** | A menu of URLs one program calls to ask another program for data or actions. |
| **JSON** | A clean, readable text format used to pass data between the website, Rust, and Python. |
| **SQLite** | A full database stored in a single normal file (`data/synapse.db`) on your computer. |
| **Proxy** | A middleman route in Next.js (`/api/*`) that forwards browser requests to the Rust server. |
| **Token** | A small chunk of text (roughly ¾ of a word) that AI models count for usage and cost. |
| **Rate limit (5h / Weekly)** | How much quota your account has left before it refreshes in a 5-hour or 7-day window. |
| **Embedding / Vector** | A list of numbers representing the *meaning* of a sentence so search can match ideas, not just exact words. |
| **Chunking** | Splitting a long document into smaller overlapping pieces so AI models can read and search it accurately. |
| **Hybrid Search (RRF)** | Combining exact keyword matches with meaning-based matches so you get the best of both worlds. |
| **Redaction** | Automatically hiding sensitive values (passwords, API keys) with `[REDACTED]` before AI sees them. |
| **MCP** | Model Context Protocol — a standard way for AI assistants to call tools like `synapse_health`. |

---

## How to Run It

From the repository root:

```bash
# Start Rust API, Python AI engine, and Next.js dashboard together
npm run dev
```

Or run individual checks:

```bash
# Rust tests & type-check
cargo test --workspace
cargo check --workspace

# Frontend lint & type-check
npm --prefix apps/web run lint
npx --prefix apps/web tsc --noEmit -p apps/web/tsconfig.json

# Python tests (mocked OpenAI, no API cost)
pytest services/ai-engine/tests
```

To enable AI extraction and semantic/hybrid search, add your OpenAI key to `services/ai-engine/.env`:

```env
OPENAI_API_KEY=your-key-here
```

---

## Connect a computer to the hosted dashboard

### macOS automatic connection

On the Mac with your agent files, install Node.js, Rust and Python, then double-click **Install Synapse Connector.command** in your Synapse folder once. It installs a login item for your macOS account and opens Synapse. Click **Connect this computer**, then **Approve** on the local connector page. In recent Chrome, allow loopback access when prompted. The connector starts at macOS login and the browser remembers the connection. Opening **Overview** syncs the agent files automatically. Keep the repository in place so the login item can find the connector.

To remove the login item and revoke the pairing without deleting SQLite, run `./Install\ Synapse\ Connector.command --uninstall` from the repository root. Open the installer again if you switch browsers or move the repository.

### Windows automatic connection

On Windows 10 or 11, install Node.js, Python, and Rust with the Windows C++ build tools. Double-click **Install Synapse Connector.cmd** in the Synapse folder. It adds a startup shortcut for the current Windows user and opens Synapse when the connector is ready. Use Chrome to select **Connect this computer → Approve** and allow loopback access. The connector starts automatically on the next Windows sign-in.

From Command Prompt, run `"Install Synapse Connector.cmd" --uninstall` to remove the startup shortcut and stop the connector while keeping the SQLite database. Connector logs are in `%LOCALAPPDATA%\Synapse Connector\connector.log`.

### Linux or manual connection

Run `npm run connect` from the repository on the computer with your agent files. Open **Integrations** on the Synapse Vercel site, choose **Connect this computer → Approve**, and allow loopback access. Keep the command running for this mode.

Synapse reads Codex recordings under `~/.codex/sessions`, Gemini CLI chat recordings under `~/.gemini/tmp/*/chats`, and Antigravity recordings under `~/.gemini/antigravity/brain`. Token usage appears when the agent recording includes model and token information. Imported records go to `data/synapse.db` on that computer. The hosted frontend fetches the paired data directly over loopback. There is no cloud upload. AI extraction and semantic search remain available from the local dashboard started with `npm run dev`.

## Deploy Synapse

### One Vercel deployment

Import the GitHub repository into one Vercel project and keep its **Root Directory** at the repository root. [vercel.json](vercel.json) builds Next.js, the Rust Docker image, and the Python Docker image together. All public requests go to Next.js. The browser uses the same site's `/api/*` routes. Vercel service bindings supply `SYNAPSE_API_SERVICE_URL` to Next.js and `SYNAPSE_AI_SERVICE_URL` to Rust at runtime.

In Vercel, open **Settings → Environment Variables** and set `PORT=8080` for the deployment environment you use. Both containers listen on that injected port. Vercel routes containers to port 80 when `PORT` is unset, so set this before deploying.

For an assignment demo, use these settings:

| Variable | Value |
| --- | --- |
| `PORT` | `8080` |
| `DATABASE_PATH` | Optional override. Defaults to `/tmp/synapse.db` when Vercel injects `PORT`. Use a writable path under `/tmp`. |
| `OPENAI_API_KEY` | Add your key as a sensitive variable to enable AI extraction and search |

Vercel container storage is temporary and each Rust instance has its own SQLite file. Use the Vercel deployment with disposable demo data. For durable data on Vercel, the Rust storage layer needs an external database. Use Deployment Protection before importing private transcripts or enabling AI calls on a shared deployment. After deploying, check `/api/health` on the project's domain for `{"api":true,"ai":true}`.

### One Docker Compose deployment with persistent storage

Run this from the repository root on a Docker host. The `synapse-data` volume stores the SQLite database, and only the web service accepts host connections. Point an HTTPS reverse proxy at `127.0.0.1:3000` to serve the whole stack at one URL.

```sh
SYNAPSE_API_URL=http://api:8080 SYNAPSE_AI_URL=http://ai:8000 \
  docker compose --env-file services/.env up -d --build --wait
curl -fsS http://127.0.0.1:3000/api/health
```

## Troubleshooting

- **`POST /extract` returns `503 Service Unavailable`** — `OPENAI_API_KEY` is missing in `services/ai-engine/.env`. Add it and restart the AI engine.
- **Sidebar says `Run sync to populate`** — Make sure `synapse-api` is running the latest build (`GET /api/usage` should return `200`). Opening `/` triggers a background sync automatically.
- **Old `gemini` vs `antigravity` project counts** — Sessions imported before `antigravity` was added as its own source may still carry `source = "gemini"` in SQLite. New imports distinguish `codex`, `gemini`, and `antigravity`.
- **`error: could not find Cargo.toml`** — Only happens if you run `cargo` outside the `synapse/` folder. You don't need to run `cargo run -p synapse-cli -- sync` anymore because the API and dashboard sync automatically.
