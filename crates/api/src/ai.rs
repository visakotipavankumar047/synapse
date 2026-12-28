//! The only HTTP client used to call the configured Python AI engine.

use std::{sync::Arc, time::Duration};

use axum::http::StatusCode;
use reqwest::{Client, Response, Url, redirect::Policy};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::Semaphore;

use crate::error::ApiError;

const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone)]
pub struct AiEngine {
    client: Client,
    base: Url,
    requests: Arc<Semaphore>,
}

impl AiEngine {
    pub fn new(base: &str) -> anyhow::Result<Self> {
        let base = Url::parse(base)?;
        anyhow::ensure!(
            matches!(base.scheme(), "http" | "https")
                && base.host_str().is_some()
                && base.username().is_empty()
                && base.password().is_none()
                && base.query().is_none()
                && base.fragment().is_none(),
            "AI service URL must be an HTTP or HTTPS base URL, such as http://127.0.0.1:8000"
        );
        Ok(Self {
            client: Client::builder()
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_secs(50))
                .redirect(Policy::none())
                .no_proxy()
                .build()?,
            base,
            requests: Arc::new(Semaphore::new(4)),
        })
    }

    fn endpoint(&self, path: &str) -> Url {
        let mut url = self.base.clone();
        url.set_path(&format!("{}{path}", self.base.path().trim_end_matches('/')));
        url
    }

    pub async fn healthy(&self) -> bool {
        if let Ok(response) = self
            .client
            .get(self.endpoint("/health"))
            .timeout(Duration::from_secs(2))
            .send()
            .await
            && response.status().is_success()
            && let Ok(body) = read_json(response, 4096).await
        {
            return body["service"] == "synapse-ai-engine" && body["status"] == "running";
        }
        false
    }

    pub async fn post(&self, path: &'static str, body: &impl Serialize) -> Result<Value, ApiError> {
        let _permit = self.requests.try_acquire().map_err(|_| {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "ai_busy",
                "The AI engine is busy. Try again shortly.",
            )
        })?;
        let response = self
            .client
            .post(self.endpoint(path))
            .json(body)
            .send()
            .await
            .map_err(transport_error)?;
        let status = response.status();
        if status.is_success() {
            return read_json(response, MAX_RESPONSE_BYTES).await;
        }

        match status {
            StatusCode::UNPROCESSABLE_ENTITY
            | StatusCode::TOO_MANY_REQUESTS
            | StatusCode::SERVICE_UNAVAILABLE
            | StatusCode::GATEWAY_TIMEOUT => {
                let body = read_json(response, 128 * 1024).await?;
                let detail = body
                    .get("detail")
                    .filter(|item| item.is_string() || item.is_array())
                    .cloned()
                    .unwrap_or_else(|| {
                        Value::from("The AI engine could not complete the request.")
                    });
                Err(ApiError::new(status, "ai_request_failed", detail))
            }
            _ => Err(ApiError::new(
                StatusCode::BAD_GATEWAY,
                "ai_request_failed",
                "The AI engine could not complete the request.",
            )),
        }
    }
}

async fn read_json(mut response: Response, limit: usize) -> Result<Value, ApiError> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(ApiError::ai_response());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if chunk.len() > limit - body.len() {
            return Err(ApiError::ai_response());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| ApiError::ai_response())
}

fn transport_error(error: reqwest::Error) -> ApiError {
    if error.is_timeout() {
        ApiError::new(
            StatusCode::GATEWAY_TIMEOUT,
            "ai_timeout",
            "The AI engine did not respond in time.",
        )
    } else {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            "ai_unreachable",
            "Could not communicate with the AI engine.",
        )
    }
}
