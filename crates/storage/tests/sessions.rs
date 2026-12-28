use std::path::PathBuf;

use rusqlite::Connection;
use synapse_core::models::{Decision, Extraction, Message, NewSession, Role, Source};
use synapse_storage::{ImportOutcome, Repository, SessionFilter};
use uuid::Uuid;

struct TestDatabase(PathBuf);

impl Drop for TestDatabase {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[test]
fn legacy_identities_import_and_extraction_survive_restart() -> anyhow::Result<()> {
    let path = TestDatabase(std::env::temp_dir().join(format!("synapse-{}.db", Uuid::new_v4())));
    let legacy = Connection::open(&path.0)?;
    legacy.execute_batch(
        "CREATE TABLE sessions (
            source TEXT NOT NULL, external_id TEXT NOT NULL, PRIMARY KEY (source, external_id)
        ) WITHOUT ROWID;
        INSERT INTO sessions VALUES ('codex', 'legacy-id'), ('gemini', 'identity-only');",
    )?;
    drop(legacy);

    let input = NewSession {
        source: Source::Codex,
        external_id: "legacy-id".into(),
        project: "demo".into(),
        title: "Choose SQLite".into(),
        messages: vec![Message {
            id: "prompt-1".into(),
            role: Role::User,
            content: "Use SQLite for local storage.".into(),
        }],
    };
    let mut database = Repository::open(&path.0)?;
    let ImportOutcome::Created(created) = database.import(input.clone())? else {
        panic!("A legacy identity should accept its first session record");
    };
    let ImportOutcome::Existing(existing) = database.import(input.clone())? else {
        panic!("Reimport should return the existing record");
    };
    assert_eq!(existing.id, created.id);

    let mut modified = input;
    modified.title = "Different title".into();
    assert!(matches!(
        database.import(modified)?,
        ImportOutcome::Conflict
    ));

    let extraction = Extraction {
        session_id: created.id,
        model: "synthetic".into(),
        summary: "The session selected SQLite.".into(),
        decisions: vec![Decision {
            title: "Use SQLite".into(),
            rationale: "The app runs locally.".into(),
            alternatives: vec![],
            evidence_message_ids: vec!["prompt-1".into()],
        }],
    };
    database.store_extraction(extraction.clone())?;
    drop(database);

    let database = Repository::open(&path.0)?;
    let stored = database.get(created.id)?.expect("session after restart");
    assert_eq!(stored.extraction, Some(extraction));
    assert_eq!(stored.summary.title, "Choose SQLite");
    assert_eq!(database.analytics()?.sessions, 1);
    assert_eq!(database.analytics()?.decisions, 1);
    let saved = database.decisions(SessionFilter {
        project: Some("demo".into()),
        source: Some(Source::Codex),
        limit: 20,
        offset: 0,
    })?;
    assert_eq!(saved[0].decision.evidence_message_ids, ["prompt-1"]);
    drop(database);

    let connection = Connection::open(&path.0)?;
    let identities = connection.query_row("SELECT count(*) FROM sessions", [], |row| {
        row.get::<_, i64>(0)
    })?;
    assert_eq!(identities, 2);
    Ok(())
}
