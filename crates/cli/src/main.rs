use std::{
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::Result;
use clap::{Parser, Subcommand, ValueEnum};
use reqwest::{StatusCode, blocking::Client};
use synapse_ingestion::{
    SourceFilter, default_antigravity_dir, default_codex_dir, discover, discover_usage,
};

#[derive(Parser)]
#[command(name = "synapse", about = "Sync local agent sessions into Synapse")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Clone, Copy, ValueEnum)]
enum SourceArg {
    All,
    Codex,
    Gemini,
    Antigravity,
}

impl From<SourceArg> for SourceFilter {
    fn from(value: SourceArg) -> Self {
        match value {
            SourceArg::All => Self::All,
            SourceArg::Codex => Self::Codex,
            SourceArg::Gemini => Self::Gemini,
            SourceArg::Antigravity => Self::Antigravity,
        }
    }
}

#[derive(Subcommand)]
enum Commands {
    /// Discover local Codex and Antigravity sessions and import them via the Synapse API.
    Sync {
        #[arg(long, default_value = "http://127.0.0.1:8080")]
        api_url: String,
        #[arg(long, value_enum, default_value_t = SourceArg::All)]
        source: SourceArg,
        #[arg(long)]
        project: Option<String>,
        #[arg(long)]
        codex_dir: Option<PathBuf>,
        #[arg(long)]
        antigravity_dir: Option<PathBuf>,
    },
}

fn main() -> Result<()> {
    match Cli::parse().command {
        Commands::Sync {
            api_url,
            source,
            project,
            codex_dir,
            antigravity_dir,
        } => {
            let codex_dir = codex_dir.or_else(default_codex_dir);
            let antigravity_dir = antigravity_dir.or_else(default_antigravity_dir);
            let discovered = discover(
                source.into(),
                codex_dir.as_deref(),
                antigravity_dir.as_deref(),
                project.as_deref(),
            );

            let base = api_url.trim_end_matches('/');
            let endpoint = format!("{base}/sessions");
            let client = Client::new();
            let (mut created, mut existing, mut conflicts, mut failed) = (0usize, 0usize, 0usize, 0usize);

            for session in discovered.sessions {
                match client.post(&endpoint).json(&session).send() {
                    Ok(resp) if resp.status() == StatusCode::CREATED => created += 1,
                    Ok(resp) if resp.status() == StatusCode::OK => existing += 1,
                    Ok(resp) if resp.status() == StatusCode::CONFLICT => conflicts += 1,
                    Ok(resp) => {
                        eprintln!(
                            "failed {}: HTTP {}",
                            session.external_id,
                            resp.status()
                        );
                        failed += 1;
                    }
                    Err(err) => {
                        eprintln!("failed {}: {err}", session.external_id);
                        failed += 1;
                    }
                }
            }

            let now_secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let usage = discover_usage(
                source.into(),
                codex_dir.as_deref(),
                antigravity_dir.as_deref(),
                now_secs,
            );
            match client.post(format!("{base}/usage")).json(&usage).send() {
                Ok(resp) if resp.status().is_success() => {}
                Ok(resp) => eprintln!("failed usage sync: HTTP {}", resp.status()),
                Err(err) => eprintln!("failed usage sync: {err}"),
            }

            println!(
                "sync complete: created={created} existing={existing} conflicts={conflicts} skipped={} failed={failed} models={}",
                discovered.skipped,
                usage.len()
            );
            Ok(())
        }
    }
}
