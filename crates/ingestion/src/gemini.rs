//! Read Gemini CLI's local JSON and append-only JSONL chat recordings.

use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
};

use serde_json::Value;
use synapse_core::models::{NewSession, Role, Source};
use walkdir::WalkDir;

use crate::{build_session, extract_content_text, project_from_path, user_home};

const MAX_RECORDING_BYTES: u64 = 32 * 1024 * 1024;

pub fn default_gemini_dir() -> Option<PathBuf> {
    let home = std::env::var_os("GEMINI_CLI_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(user_home)?;
    Some(home.join(".gemini/tmp"))
}

pub(crate) fn recordings(root: &Path) -> impl Iterator<Item = PathBuf> {
    WalkDir::new(root)
        .min_depth(3)
        .max_depth(3)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| {
            let path = entry.path();
            entry.file_type().is_file()
                && path
                    .parent()
                    .and_then(Path::file_name)
                    .is_some_and(|name| name == "chats")
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("session-"))
                && matches!(
                    path.extension().and_then(|ext| ext.to_str()),
                    Some("json" | "jsonl")
                )
        })
        .map(|entry| entry.into_path())
}

pub(crate) struct Recording {
    pub id: String,
    pub messages: Vec<Value>,
}

pub(crate) fn read_recording(path: &Path) -> anyhow::Result<Recording> {
    let file = File::open(path)?;
    anyhow::ensure!(
        file.metadata()?.len() <= MAX_RECORDING_BYTES,
        "Gemini recording is too large"
    );
    let reader = BufReader::new(file.take(MAX_RECORDING_BYTES));
    let (mut metadata, mut messages) = (Value::Null, Vec::new());
    if path.extension().is_some_and(|ext| ext == "json") {
        metadata = serde_json::from_reader(reader)?;
        messages = metadata
            .get_mut("messages")
            .map(Value::take)
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default();
    } else {
        for line in reader.lines() {
            let line = line?;
            let Ok(mut record) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if record.get("sessionId").is_some() && metadata.is_null() {
                metadata = record;
            } else if let Some(set) = record.get_mut("$set") {
                if let Some(updated) = set
                    .get_mut("messages")
                    .map(Value::take)
                    .and_then(|value| value.as_array().cloned())
                {
                    messages = updated;
                }
            } else if let Some(id) = record.get("$rewindTo").and_then(Value::as_str) {
                if let Some(index) = messages.iter().position(|message| message["id"] == id) {
                    messages.truncate(index);
                }
            } else if let Some(patch) = record.get("$patch") {
                apply_patch(&mut messages, patch);
            } else if record.get("id").is_some() && record.get("type").is_some() {
                messages.push(record);
            }
        }
    }
    anyhow::ensure!(metadata["kind"] != "subagent", "Subagent recording");
    let id = metadata["sessionId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| anyhow::anyhow!("Gemini recording has no session ID"))?;
    Ok(Recording {
        id: id.to_owned(),
        messages,
    })
}

fn apply_patch(messages: &mut Vec<Value>, patch: &Value) {
    if let Some(removed) = patch["removeIds"].as_array() {
        messages.retain(|message| !removed.contains(&message["id"]));
    }
    let updates = patch["updates"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(patch));
    for update in updates {
        if let (Some(id), Some(content)) = (update["id"].as_str(), update.get("content"))
            && let Some(message) = messages.iter_mut().find(|message| message["id"] == id)
        {
            message["content"] = content.clone();
        }
    }
    if let Some(order) = patch["orderIds"].as_array() {
        messages.sort_by_key(|message| {
            order
                .iter()
                .position(|id| id == &message["id"])
                .unwrap_or(usize::MAX)
        });
    }
}

pub(crate) fn parse_session(path: &Path) -> anyhow::Result<Option<NewSession>> {
    let recording = read_recording(path)?;
    let project_dir = path
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| anyhow::anyhow!("Missing project directory"))?;
    let project = fs::read_to_string(project_dir.join(".project_root"))
        .ok()
        .and_then(|root| project_from_path(root.trim()))
        .or_else(|| project_dir.file_name()?.to_str().map(str::to_owned))
        .unwrap_or_else(|| "gemini".to_owned());
    let messages = recording
        .messages
        .iter()
        .filter_map(|value| {
            let role = match value["type"].as_str()? {
                "user" => Role::User,
                "gemini" => Role::Assistant,
                _ => return None,
            };
            Some((
                value["id"].as_str()?.to_owned(),
                role,
                extract_content_text(value.get("content")),
            ))
        })
        .collect();
    Ok(build_session(
        Source::Gemini,
        &recording.id,
        &project,
        messages,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_legacy_and_append_only_recordings() -> anyhow::Result<()> {
        let root = std::env::temp_dir().join(format!("synapse-gemini-test-{}", std::process::id()));
        let chats = root.join("project-slug/chats");
        fs::create_dir_all(&chats)?;
        fs::write(
            root.join("project-slug/.project_root"),
            "/Users/test/Projects/example",
        )?;

        let legacy = chats.join("session-legacy.json");
        fs::write(
            &legacy,
            r#"{"sessionId":"legacy","messages":[{"id":"1","type":"user","content":"Legacy note"}]}"#,
        )?;
        let saved = parse_session(&legacy)?.unwrap();
        assert_eq!(saved.source, Source::Gemini);
        assert_eq!(saved.project, "example");
        assert_eq!(saved.messages[0].content, "Legacy note");

        let append_only = chats.join("session-new.jsonl");
        fs::write(
            &append_only,
            concat!(
                r#"{"sessionId":"current","projectHash":"hash"}"#,
                "\n",
                r#"{"id":"1","type":"user","content":[{"text":"Create a project"}]}"#,
                "\n",
                r#"{"id":"2","type":"gemini","content":"Old answer"}"#,
                "\n",
                r#"{"$rewindTo":"2"}"#,
                "\n",
                r#"{"id":"3","type":"gemini","content":"New answer","model":"gemini-test","tokens":{"total":12}}"#,
                "\n",
                r#"{"$patch":{"id":"3","content":"Final answer"}}"#,
                "\n",
            ),
        )?;
        assert_eq!(recordings(&root).count(), 2);
        let saved = parse_session(&append_only)?.unwrap();
        assert_eq!(saved.external_id, "current");
        assert_eq!(saved.messages.len(), 2);
        assert_eq!(saved.messages[1].content, "Final answer");
        assert_eq!(
            read_recording(&append_only)?.messages[1]["tokens"]["total"],
            12
        );
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
