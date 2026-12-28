//! Discover and parse local Codex CLI and Antigravity session transcripts.

mod gemini;
mod usage;
pub use gemini::default_gemini_dir;
pub use usage::discover_usage;

use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};

use serde_json::Value;
use synapse_core::models::{Message, NewSession, Role, Source};
use walkdir::WalkDir;

const MAX_MESSAGES: usize = 100;
const MAX_MESSAGE_CHARS: usize = 4_000;
const MAX_TOTAL_CHARS: usize = 30_000;
const MAX_TITLE_CHARS: usize = 120;
const MAX_ID_CHARS: usize = 180;
const MAX_PROJECT_CHARS: usize = 120;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceFilter {
    All,
    Codex,
    Gemini,
    Antigravity,
}

#[derive(Debug, Default)]
pub struct DiscoveryResult {
    pub sessions: Vec<NewSession>,
    pub skipped: usize,
}

fn user_home() -> Option<PathBuf> {
    let primary = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(primary).filter(|value| !value.is_empty()).map(PathBuf::from)
}

pub fn default_codex_dir() -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("CODEX_HOME").filter(|home| !home.is_empty()) {
        return Some(PathBuf::from(home).join("sessions"));
    }
    user_home().map(|home| home.join(".codex/sessions"))
}

pub fn default_antigravity_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("SYNAPSE_ANTIGRAVITY_DIR").filter(|dir| !dir.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    user_home().map(|home| home.join(".gemini/antigravity/brain"))
}

pub fn discover(
    filter: SourceFilter,
    codex_dir: Option<&Path>,
    antigravity_dir: Option<&Path>,
    project_filter: Option<&str>,
) -> DiscoveryResult {
    let mut result = DiscoveryResult::default();
    let needle = project_filter.map(|p| p.trim().to_ascii_lowercase());

    if matches!(filter, SourceFilter::All | SourceFilter::Codex)
        && let Some(dir) = codex_dir.filter(|d| d.is_dir())
    {
        for entry in WalkDir::new(dir).into_iter().filter_map(Result::ok) {
            let path = entry.path();
            if entry.file_type().is_file()
                && path.extension().and_then(|e| e.to_str()) == Some("jsonl")
            {
                match parse_codex_file(path) {
                    Ok(Some(session)) if matches_project(&session, needle.as_deref()) => {
                        result.sessions.push(session);
                    }
                    _ => result.skipped += 1,
                }
            }
        }
    }

    if matches!(filter, SourceFilter::All | SourceFilter::Gemini)
        && let Some(dir) = default_gemini_dir().filter(|dir| dir.is_dir())
    {
        for path in gemini::recordings(&dir) {
            match gemini::parse_session(&path) {
                Ok(Some(session)) if matches_project(&session, needle.as_deref()) => {
                    result.sessions.push(session);
                }
                _ => result.skipped += 1,
            }
        }
    }

    if matches!(filter, SourceFilter::All | SourceFilter::Antigravity)
        && let Some(dir) = antigravity_dir.filter(|d| d.is_dir())
    {
        for entry in WalkDir::new(dir).into_iter().filter_map(Result::ok) {
            let path = entry.path();
            if entry.file_type().is_file()
                && path.file_name().and_then(|n| n.to_str()) == Some("transcript.jsonl")
            {
                match parse_antigravity_file(path) {
                    Ok(Some(session)) if matches_project(&session, needle.as_deref()) => {
                        result.sessions.push(session);
                    }
                    _ => result.skipped += 1,
                }
            }
        }
    }

    result
}

fn matches_project(session: &NewSession, filter: Option<&str>) -> bool {
    match filter {
        None | Some("") => true,
        Some(needle) => session.project.to_ascii_lowercase() == needle,
    }
}

pub fn parse_codex_file(path: &Path) -> anyhow::Result<Option<NewSession>> {
    let reader = BufReader::new(File::open(path)?);
    let mut external_id: Option<String> = None;
    let mut project: Option<String> = None;
    let mut raw_messages: Vec<(String, Role, String)> = Vec::new();

    for line in reader.lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(entry_type) = value.get("type").and_then(Value::as_str) else {
            continue;
        };
        let payload = value.get("payload").unwrap_or(&Value::Null);

        if entry_type == "session_meta" {
            if external_id.is_none() {
                external_id = payload
                    .get("id")
                    .or_else(|| payload.get("session_id"))
                    .and_then(Value::as_str)
                    .map(str::to_owned);
            }
            if project.is_none() {
                project = payload
                    .get("cwd")
                    .and_then(Value::as_str)
                    .and_then(project_from_path);
            }
            continue;
        }

        if entry_type == "response_item"
            && payload.get("type").and_then(Value::as_str) == Some("message")
        {
            let role = match payload.get("role").and_then(Value::as_str) {
                Some("user") => Role::User,
                Some("assistant") => Role::Assistant,
                _ => continue,
            };
            let text = extract_content_text(payload.get("content"));
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .map(|s| format!("codex-{s}"))
                .unwrap_or_else(|| format!("m{}", raw_messages.len() + 1));
            raw_messages.push((id, role, trimmed.to_owned()));
        }
    }

    let id = external_id
        .or_else(|| path.file_stem().and_then(|s| s.to_str()).map(str::to_owned))
        .unwrap_or_default();
    let project = project.unwrap_or_else(|| "codex".to_owned());
    Ok(build_session(Source::Codex, &id, &project, raw_messages))
}

pub fn parse_antigravity_file(path: &Path) -> anyhow::Result<Option<NewSession>> {
    let reader = BufReader::new(File::open(path)?);
    let mut project: Option<String> = None;
    let mut raw_messages: Vec<(String, Role, String)> = Vec::new();

    for line in reader.lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let step_type = value.get("type").and_then(Value::as_str).unwrap_or("");
        let role = match step_type {
            "USER_INPUT" => Role::User,
            "PLANNER_RESPONSE" => Role::Assistant,
            _ => continue,
        };
        let Some(content) = value.get("content").and_then(Value::as_str) else {
            continue;
        };
        let cleaned = strip_user_request_tags(content);
        if cleaned.is_empty() {
            continue;
        }
        if project.is_none() {
            project = infer_project_from_text(&cleaned);
        }
        let step = value
            .get("step_index")
            .and_then(Value::as_u64)
            .map(|i| format!("s{i}"))
            .unwrap_or_else(|| format!("m{}", raw_messages.len() + 1));
        raw_messages.push((step, role, cleaned));
    }

    // .../brain/<conversation-id>/.system_generated/logs/transcript.jsonl
    let external_id = path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .and_then(Path::file_name)
        .and_then(|n| n.to_str())
        .map(|id| format!("ag-{id}"))
        .unwrap_or_default();
    let project = project.unwrap_or_else(|| "antigravity".to_owned());
    Ok(build_session(Source::Antigravity, &external_id, &project, raw_messages))
}

fn build_session(
    source: Source,
    external_id: &str,
    project: &str,
    raw_messages: Vec<(String, Role, String)>,
) -> Option<NewSession> {
    if external_id.trim().is_empty() || raw_messages.is_empty() {
        return None;
    }

    let title_source = raw_messages
        .iter()
        .find(|(_, role, _)| *role == Role::User)
        .or_else(|| raw_messages.first())
        .map(|(_, _, text)| text.as_str())
        .unwrap_or(external_id);
    let title = first_line_truncated(title_source, MAX_TITLE_CHARS);
    let title = if title.is_empty() {
        truncate_chars(external_id, MAX_TITLE_CHARS)
    } else {
        title
    };

    let mut messages = Vec::new();
    let mut used_ids = std::collections::HashSet::new();
    let mut total_chars = 0usize;

    for (index, (raw_id, role, content)) in raw_messages.into_iter().enumerate() {
        if messages.len() >= MAX_MESSAGES || total_chars >= MAX_TOTAL_CHARS {
            break;
        }
        let remaining = MAX_TOTAL_CHARS - total_chars;
        let limit = MAX_MESSAGE_CHARS.min(remaining);
        let text = truncate_chars(content.trim(), limit);
        if text.is_empty() {
            continue;
        }
        let mut id = truncate_chars(&raw_id, MAX_ID_CHARS);
        if id.is_empty() || !used_ids.insert(id.clone()) {
            id = format!("m{}", index + 1);
            if !used_ids.insert(id.clone()) {
                continue;
            }
        }
        total_chars += text.chars().count();
        messages.push(Message {
            id,
            role,
            content: text,
        });
    }

    let mut session = NewSession {
        source,
        external_id: truncate_chars(external_id.trim(), MAX_ID_CHARS),
        project: truncate_chars(project.trim(), MAX_PROJECT_CHARS),
        title,
        messages,
    };
    session.validate().ok()?;
    Some(session)
}

fn extract_content_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn strip_user_request_tags(content: &str) -> String {
    if let Some(start) = content.find("<USER_REQUEST>")
        && let Some(end) = content.find("</USER_REQUEST>")
        && end > start + "<USER_REQUEST>".len()
    {
        return content[start + "<USER_REQUEST>".len()..end]
            .trim()
            .to_owned();
    }
    content.trim().to_owned()
}

fn project_from_path(cwd: &str) -> Option<String> {
    Path::new(cwd)
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn infer_project_from_text(text: &str) -> Option<String> {
    let text = text.replace('\\', "/");
    for marker in ["/Projects/", "/projects/"] {
        if let Some(idx) = text.find(marker) {
            let rest = &text[idx + marker.len()..];
            let name: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            if !name.is_empty() {
                return Some(name);
            }
        }
    }
    None
}

fn first_line_truncated(text: &str, max_chars: usize) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    truncate_chars(line, max_chars)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect::<String>().trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_file(name: &str, contents: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("synapse-ingestion-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        let mut file = File::create(&path).unwrap();
        file.write_all(contents.as_bytes()).unwrap();
        path
    }

    #[test]
    fn parses_codex_session() {
        let path = temp_file(
            "codex.jsonl",
            concat!(
                r#"{"type":"session_meta","payload":{"id":"codex-123","cwd":"/Users/me/Projects/synapse"}}"#,
                "\n",
                r#"{"type":"response_item","payload":{"type":"message","id":"1","role":"developer","content":[{"type":"input_text","text":"system noise"}]}}"#,
                "\n",
                r#"{"type":"response_item","payload":{"type":"message","id":"2","role":"user","content":[{"type":"input_text","text":"Remove demo data\nplease"}]}}"#,
                "\n",
                r#"{"type":"response_item","payload":{"type":"message","id":"3","role":"assistant","content":[{"type":"output_text","text":"Done."}]}}"#,
                "\n"
            ),
        );
        let session = parse_codex_file(&path).unwrap().unwrap();
        assert_eq!(session.source, Source::Codex);
        assert_eq!(session.external_id, "codex-123");
        assert_eq!(session.project, "synapse");
        assert_eq!(session.title, "Remove demo data");
        assert_eq!(session.messages.len(), 2);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn parses_antigravity_transcript() {
        let dir = std::env::temp_dir()
            .join(format!("synapse-ag-test-{}", std::process::id()))
            .join("conv-abc/.system_generated/logs");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("transcript.jsonl");
        std::fs::write(
            &path,
            concat!(
                r#"{"step_index":0,"type":"USER_INPUT","content":"<USER_REQUEST>\nCheck /Projects/synapse build\n</USER_REQUEST>"}"#,
                "\n",
                r#"{"step_index":1,"type":"PLANNER_RESPONSE","content":"All green."}"#,
                "\n"
            ),
        )
        .unwrap();
        let session = parse_antigravity_file(&path).unwrap().unwrap();
        assert_eq!(session.source, Source::Antigravity);
        assert_eq!(session.external_id, "ag-conv-abc");
        assert_eq!(session.project, "synapse");
        assert_eq!(session.title, "Check /Projects/synapse build");
        assert_eq!(session.messages.len(), 2);
        let _ = std::fs::remove_dir_all(
            std::env::temp_dir().join(format!("synapse-ag-test-{}", std::process::id())),
        );
    }
}
