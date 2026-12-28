mod ai;
mod error;
mod routes;
mod state;

use std::{env, path::Path};

use ai::AiEngine;
use state::AppState;
use synapse_storage::Repository;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::builder()
                .with_default_directive(tracing::Level::INFO.into())
                .from_env_lossy(),
        )
        .init();

    let database_path = env::var_os("DATABASE_PATH").unwrap_or_else(|| "data/synapse.db".into());
    let repository = Repository::open(Path::new(&database_path))
        .expect("failed to initialize the SQLite database");
    let ai_url = env::var("SYNAPSE_AI_SERVICE_URL")
        .or_else(|_| env::var("SYNAPSE_AI_URL"))
        .unwrap_or_else(|_| "http://127.0.0.1:8000".into());
    let ai = AiEngine::new(&ai_url).expect("failed to configure the AI engine");
    let state = AppState::new(repository, ai);
    let sync_state = state.clone();
    tokio::spawn(async move {
        if routes::sync_local(&sync_state).await.is_err() {
            tracing::warn!("initial local sync failed");
        }
    });
    let app = routes::router(state);
    let bind = env::var("SYNAPSE_API_BIND").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .expect("failed to bind Synapse API");

    tracing::info!(address = %bind, "Synapse API listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("failed to serve Synapse API");
}

async fn shutdown_signal() {
    let interrupt = tokio::signal::ctrl_c();
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};

        let mut terminate = signal(SignalKind::terminate()).expect("failed to listen for SIGTERM");
        tokio::select! {
            result = interrupt => result.expect("failed to listen for Ctrl-C"),
            _ = terminate.recv() => {}
        }
    }
    #[cfg(not(unix))]
    interrupt.await.expect("failed to listen for Ctrl-C");
}
