//! Keep shared dependencies together and run synchronous SQLite off the runtime threads.

use std::sync::Arc;

use synapse_storage::Repository;
use tokio::{sync::Mutex, task::spawn_blocking};

use crate::{ai::AiEngine, error::ApiError};

#[derive(Clone)]
pub struct AppState {
    repository: Arc<Mutex<Repository>>,
    pub ai: AiEngine,
    pub extraction: Arc<Mutex<()>>,
}

impl AppState {
    pub fn new(repository: Repository, ai: AiEngine) -> Self {
        Self {
            repository: Arc::new(Mutex::new(repository)),
            ai,
            extraction: Arc::new(Mutex::new(())),
        }
    }

    pub async fn database<T, F>(&self, operation: F) -> Result<T, ApiError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Repository) -> anyhow::Result<T> + Send + 'static,
    {
        let mut repository = self.repository.clone().lock_owned().await;
        let result = spawn_blocking(move || operation(&mut repository))
            .await
            .map_err(|error| {
                tracing::error!(error = %error, "SQLite worker stopped unexpectedly");
                ApiError::database()
            })?;
        result.map_err(|_| {
            tracing::error!("SQLite operation failed");
            ApiError::database()
        })
    }
}
