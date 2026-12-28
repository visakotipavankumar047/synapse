//! Shared records for the API, SQLite repository, and AI engine.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Codex,
    Gemini,
    Antigravity,
}

impl Source {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Antigravity => "antigravity",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Assistant,
    Tool,
    System,
    Developer,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Message {
    pub id: String,
    pub role: Role,
    pub content: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NewSession {
    pub source: Source,
    pub external_id: String,
    pub project: String,
    pub title: String,
    pub messages: Vec<Message>,
}

impl NewSession {
    pub fn validate(&mut self) -> Result<(), &'static str> {
        self.external_id = self.external_id.trim().to_owned();
        self.project = self.project.trim().to_owned();
        self.title = self.title.trim().to_owned();

        if !valid_text(&self.external_id, 180) {
            return Err("external_id must contain 1 to 180 characters.");
        }
        if !valid_text(&self.project, 120) || !valid_text(&self.title, 120) {
            return Err("project and title must contain 1 to 120 characters each.");
        }
        if !(1..=100).contains(&self.messages.len()) {
            return Err("A transcript must contain 1 to 100 messages.");
        }
        let mut ids = HashSet::new();
        let mut characters = 0;
        for message in &mut self.messages {
            message.id = message.id.trim().to_owned();
            if !valid_text(&message.id, 180) || !ids.insert(message.id.as_str()) {
                return Err("Message IDs must be unique and contain 1 to 180 characters.");
            }
            let trimmed = message.content.trim();
            if !valid_text(trimmed, 8000) {
                return Err("Each message must contain 1 to 8,000 nonblank characters.");
            }
            characters += message.content.chars().count();
        }
        if characters > 32_000 {
            return Err("A transcript can contain at most 32,000 characters.");
        }
        Ok(())
    }
}

fn valid_text(text: &str, limit: usize) -> bool {
    !text.is_empty() && text.chars().count() <= limit
}

#[derive(Debug, Serialize)]
pub struct SessionSummary {
    pub id: Uuid,
    pub source: Source,
    pub external_id: String,
    pub project: String,
    pub title: String,
    pub imported_at: String,
    pub analyzed: bool,
}

#[derive(Debug, Serialize)]
pub struct Session {
    #[serde(flatten)]
    pub summary: SessionSummary,
    pub messages: Vec<Message>,
    pub extraction: Option<Extraction>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub title: String,
    pub rationale: String,
    pub alternatives: Vec<String>,
    pub evidence_message_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Extraction {
    pub session_id: Uuid,
    pub model: String,
    pub summary: String,
    pub decisions: Vec<Decision>,
}

#[derive(Debug, Serialize)]
pub struct SavedDecision {
    pub session_id: Uuid,
    pub project: String,
    #[serde(flatten)]
    pub decision: Decision,
}

#[derive(Debug, Serialize)]
pub struct Project {
    pub name: String,
    pub sessions: i64,
    pub decisions: i64,
}

#[derive(Debug, Serialize)]
pub struct Analytics {
    pub projects: i64,
    pub sessions: i64,
    pub analyzed_sessions: i64,
    pub decisions: i64,
    pub codex_sessions: i64,
    pub gemini_sessions: i64,
    pub antigravity_sessions: i64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct RateLimitWindow {
    pub window_minutes: i64,
    pub used_percent: f64,
    pub remaining_percent: f64,
    pub resets_at: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct ModelUsage {
    pub source: Source,
    pub model: String,
    pub input_tokens: i64,
    pub cached_tokens: i64,
    pub output_tokens: i64,
    pub total_tokens: i64,
    pub tokens_5h: i64,
    pub tokens_7d: i64,
    pub primary_limit: Option<RateLimitWindow>,
    pub secondary_limit: Option<RateLimitWindow>,
    pub plan_type: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UsageReport {
    pub models: Vec<ModelUsage>,
}
