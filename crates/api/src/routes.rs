//! The HTTP surface and the workflows that combine SQLite with the Python service.

use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, Path, Query, State,
        rejection::{JsonRejection, QueryRejection},
    },
    http::StatusCode,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

static SYNC_RUNNING: AtomicBool = AtomicBool::new(false);

use synapse_core::models::{
    Analytics, Extraction, ModelUsage, NewSession, Project, SavedDecision, Session,
    SessionSummary, Source, UsageReport,
};
use synapse_ingestion::{
    SourceFilter, default_antigravity_dir, default_codex_dir, discover, discover_usage,
};
use synapse_storage::{ImportOutcome, SessionFilter};
use uuid::Uuid;

use crate::{error::ApiError, state::AppState};

const SEARCH_CANDIDATES: u32 = 40;

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/ai/health", get(ai_health))
        .route(
            "/ai/{operation}",
            post(ai_operation).layer(DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route("/sessions", get(list_sessions).post(import_session))
        .route("/sessions/{id}", get(get_session))
        .route("/sessions/{id}/extract", post(extract_session))
        .route("/projects", get(projects))
        .route("/decisions", get(decisions))
        .route("/analytics", get(analytics))
        .route("/usage", get(get_usage).post(save_usage))
        .route("/sync", get(sync_status).post(sync_endpoint))
        .route("/search", post(search))
        .with_state(state)
}

async fn health() -> Json<Value> {
    Json(json!({
        "service": "synapse-api", "status": "running", "version": env!("CARGO_PKG_VERSION")
    }))
}

async fn ai_health(State(state): State<AppState>) -> (StatusCode, Json<Value>) {
    let (code, status) = if state.ai.healthy().await {
        (StatusCode::OK, "running")
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, "unavailable")
    };
    (
        code,
        Json(json!({ "service": "synapse-ai-engine", "status": status })),
    )
}

async fn ai_operation(
    State(state): State<AppState>,
    Path(operation): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let path = match operation.as_str() {
        "extraction" => "/extraction",
        "embeddings" => "/embeddings",
        "index" => "/index",
        "search" => "/search",
        "evaluation" => "/evaluation",
        _ => return Err(ApiError::missing("Unknown AI operation.")),
    };
    let Json(body) = body?;
    Ok(Json(state.ai.post(path, &body).await?))
}

async fn import_session(
    State(state): State<AppState>,
    body: Result<Json<NewSession>, JsonRejection>,
) -> Result<(StatusCode, Json<SessionSummary>), ApiError> {
    let Json(mut input) = body?;
    input.validate().map_err(ApiError::invalid)?;
    match state.database(|database| database.import(input)).await? {
        ImportOutcome::Created(session) => Ok((StatusCode::CREATED, Json(session))),
        ImportOutcome::Existing(session) => Ok((StatusCode::OK, Json(session))),
        ImportOutcome::Conflict => Err(ApiError::new(
            StatusCode::CONFLICT,
            "session_conflict",
            "A different session already uses this source and external ID.",
        )),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    project: Option<String>,
    source: Option<Source>,
    limit: Option<u32>,
    offset: Option<u32>,
}

impl ListQuery {
    fn filter(self) -> Result<SessionFilter, ApiError> {
        let limit = self.limit.unwrap_or(20);
        if !(1..=100).contains(&limit) {
            return Err(ApiError::invalid("limit must be between 1 and 100."));
        }
        Ok(SessionFilter {
            project: validate_project(self.project)?,
            source: self.source,
            limit,
            offset: self.offset.unwrap_or(0),
        })
    }
}

async fn list_sessions(
    State(state): State<AppState>,
    query: Result<Query<ListQuery>, QueryRejection>,
) -> Result<Json<Vec<SessionSummary>>, ApiError> {
    let Query(query) = query?;
    let filter = query.filter()?;
    Ok(Json(
        state
            .database(move |database| database.list(filter))
            .await?,
    ))
}

async fn decisions(
    State(state): State<AppState>,
    query: Result<Query<ListQuery>, QueryRejection>,
) -> Result<Json<Vec<SavedDecision>>, ApiError> {
    let Query(query) = query?;
    let filter = query.filter()?;
    Ok(Json(
        state
            .database(move |database| database.decisions(filter))
            .await?,
    ))
}

async fn session(state: &AppState, id: &str) -> Result<Session, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::invalid("Session ID must be a UUID."))?;
    state
        .database(move |database| database.get(id))
        .await?
        .ok_or_else(|| ApiError::missing("Session was not found."))
}

async fn get_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Session>, ApiError> {
    Ok(Json(session(&state, &id).await?))
}

async fn extract_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Extraction>, ApiError> {
    let stored = session(&state, &id).await?;
    if let Some(extraction) = stored.extraction {
        return Ok(Json(extraction));
    }
    let _guard = state.extraction.try_lock().map_err(|_| {
        ApiError::new(
            StatusCode::CONFLICT,
            "extraction_busy",
            "Another session extraction is in progress. Try again shortly.",
        )
    })?;
    // Recheck after acquiring the lock in case another request just stored the extraction.
    let stored = session(&state, &id).await?;
    if let Some(extraction) = stored.extraction {
        return Ok(Json(extraction));
    }
    let result = state
        .ai
        .post(
            "/extraction",
            &json!({
                "session_id": stored.summary.id, "messages": stored.messages,
            }),
        )
        .await?;
    let extraction: Extraction =
        serde_json::from_value(result).map_err(|_| ApiError::ai_response())?;
    if extraction.session_id != stored.summary.id
        || extraction.summary.trim().is_empty()
        || extraction.decisions.len() > 8
        || extraction.decisions.iter().any(|decision| {
            decision.evidence_message_ids.is_empty()
                || decision
                    .evidence_message_ids
                    .iter()
                    .any(|id| !stored.messages.iter().any(|message| message.id == *id))
        })
    {
        return Err(ApiError::ai_response());
    }
    Ok(Json(
        state
            .database(move |database| database.store_extraction(extraction))
            .await?,
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectQuery {
    source: Option<Source>,
}

async fn projects(
    State(state): State<AppState>,
    query: Result<Query<ProjectQuery>, QueryRejection>,
) -> Result<Json<Vec<Project>>, ApiError> {
    let Query(query) = query?;
    Ok(Json(
        state
            .database(move |database| database.projects(query.source))
            .await?,
    ))
}

async fn analytics(State(state): State<AppState>) -> Result<Json<Analytics>, ApiError> {
    Ok(Json(state.database(|database| database.analytics()).await?))
}

async fn get_usage(State(state): State<AppState>) -> Result<Json<UsageReport>, ApiError> {
    let models = state.database(|database| database.usage()).await?;
    Ok(Json(UsageReport { models }))
}

async fn save_usage(
    State(state): State<AppState>,
    body: Result<Json<Vec<ModelUsage>>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let Json(models) = body?;
    if models.len() > 200 || models.iter().any(|m| m.model.trim().is_empty()) {
        return Err(ApiError::invalid("Invalid model usage payload."));
    }
    state
        .database(move |database| database.replace_usage(&models))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
struct SyncSummary {
    created: usize,
    existing: usize,
    conflicts: usize,
    skipped: usize,
    models: usize,
}

pub async fn sync_local(state: &AppState) -> Result<Value, ApiError> {
    let (discovered, usage) = tokio::task::spawn_blocking(|| {
        let codex_dir = default_codex_dir();
        let antigravity_dir = default_antigravity_dir();
        let discovered = discover(
            SourceFilter::All,
            codex_dir.as_deref(),
            antigravity_dir.as_deref(),
            None,
        );
        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let usage = discover_usage(
            SourceFilter::All,
            codex_dir.as_deref(),
            antigravity_dir.as_deref(),
            now_secs,
        );
        (discovered, usage)
    })
    .await
    .map_err(|_| ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "sync_failed",
        "Local session discovery could not complete.",
    ))?;
    let skipped = discovered.skipped;
    let models = usage.len();
    let summary = state
        .database(move |database| {
            let (mut created, mut existing, mut conflicts) = (0usize, 0usize, 0usize);
            for session in discovered.sessions {
                match database.import(session)? {
                    ImportOutcome::Created(_) => created += 1,
                    ImportOutcome::Existing(_) => existing += 1,
                    ImportOutcome::Conflict => conflicts += 1,
                }
            }
            database.replace_usage(&usage)?;
            Ok(SyncSummary {
                created,
                existing,
                conflicts,
                skipped,
                models,
            })
        })
        .await?;
    tracing::info!(
        created = summary.created,
        existing = summary.existing,
        conflicts = summary.conflicts,
        skipped = summary.skipped,
        models = summary.models,
        "local session sync complete"
    );
    Ok(json!(summary))
}

async fn sync_status() -> Json<Value> {
    Json(json!({ "running": SYNC_RUNNING.load(Ordering::Acquire) }))
}

pub fn start_sync(state: AppState) -> bool {
    if SYNC_RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return false;
    }
    tokio::spawn(async move {
        if sync_local(&state).await.is_err() {
            tracing::warn!("background local sync failed");
        }
        SYNC_RUNNING.store(false, Ordering::Release);
    });
    true
}

async fn sync_endpoint(State(state): State<AppState>) -> (StatusCode, Json<Value>) {
    let status = if start_sync(state) { "started" } else { "running" };
    (StatusCode::ACCEPTED, Json(json!({ "status": status })))
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum SearchMode {
    #[default]
    Keyword,
    Semantic,
    Hybrid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchRequest {
    query: String,
    project: Option<String>,
    source: Option<Source>,
    limit: Option<u32>,
    #[serde(default)]
    mode: SearchMode,
}

async fn search(
    State(state): State<AppState>,
    body: Result<Json<SearchRequest>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let Json(request) = body?;
    let query = request.query.trim();
    let limit = request.limit.unwrap_or(5);
    if query.is_empty() || query.chars().count() > 500 || !(1..=20).contains(&limit) {
        return Err(ApiError::invalid(
            "query must contain 1 to 500 characters and limit must be between 1 and 20.",
        ));
    }
    let project = validate_project(request.project)?;
    let mut sessions = state
        .database(move |database| {
            database.search_candidates(SessionFilter {
                project,
                source: request.source,
                limit: SEARCH_CANDIDATES + 1,
                offset: 0,
            })
        })
        .await?;
    let more_sessions = sessions.len() > SEARCH_CANDIDATES as usize;
    sessions.truncate(SEARCH_CANDIDATES as usize);
    if sessions.is_empty() {
        return Ok(Json(json!({
            "mode": request.mode, "embedding_model": null, "hits": [],
            "sessions_considered": 0, "more_sessions": false,
        })));
    }
    let documents: Vec<_> = sessions.iter().map(search_document).collect();
    let mut result = state
        .ai
        .post(
            "/search",
            &json!({
                "query": query, "documents": documents, "mode": request.mode, "limit": limit,
            }),
        )
        .await?;
    let fields = result.as_object_mut().ok_or_else(ApiError::ai_response)?;
    if !fields.get("hits").is_some_and(Value::is_array) {
        return Err(ApiError::ai_response());
    }
    fields.insert("sessions_considered".into(), json!(documents.len()));
    fields.insert("more_sessions".into(), json!(more_sessions));
    Ok(Json(result))
}

fn search_document(session: &Session) -> Value {
    let mut excerpt = session.summary.project.clone();
    if let Some(extraction) = &session.extraction {
        excerpt.push('\n');
        excerpt.push_str(&extraction.summary);
        for decision in &extraction.decisions {
            excerpt.push('\n');
            excerpt.push_str(&decision.title);
            excerpt.push('\n');
            excerpt.push_str(&decision.rationale);
        }
    }
    for message in &session.messages {
        excerpt.push('\n');
        excerpt.push_str(&message.content);
    }
    json!({
        "id": session.summary.id,
        "title": session.summary.title,
        "text": excerpt.chars().take(1600).collect::<String>(),
    })
}

fn validate_project(project: Option<String>) -> Result<Option<String>, ApiError> {
    let project = project.map(|project| project.trim().to_owned());
    if project
        .as_ref()
        .is_some_and(|value| value.is_empty() || value.chars().count() > 120)
    {
        return Err(ApiError::invalid(
            "project must contain 1 to 120 characters.",
        ));
    }
    Ok(project)
}
