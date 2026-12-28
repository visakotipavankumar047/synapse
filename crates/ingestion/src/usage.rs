//! Aggregate per-model token usage and provider rate-limit windows from local transcripts.

use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader},
    path::Path,
};

use chrono::DateTime;
use serde_json::Value;
use synapse_core::models::{ModelUsage, RateLimitWindow, Source};
use walkdir::WalkDir;

use crate::{SourceFilter, default_gemini_dir, gemini};

const FIVE_HOURS_SECS: i64 = 5 * 60 * 60;
const SEVEN_DAYS_SECS: i64 = 7 * 24 * 60 * 60;

#[derive(Default)]
struct Accumulator {
    input_tokens: i64,
    cached_tokens: i64,
    output_tokens: i64,
    total_tokens: i64,
    tokens_5h: i64,
    tokens_7d: i64,
    updated_ts: Option<i64>,
    updated_at: Option<String>,
}

impl Accumulator {
    fn add(&mut self, input: i64, cached: i64, output: i64, total: i64, ts: Option<i64>, raw_ts: Option<&str>, now_secs: i64) {
        self.input_tokens = self.input_tokens.saturating_add(input);
        self.cached_tokens = self.cached_tokens.saturating_add(cached);
        self.output_tokens = self.output_tokens.saturating_add(output);
        self.total_tokens = self.total_tokens.saturating_add(total);
        if let Some(event_ts) = ts {
            let age = now_secs.saturating_sub(event_ts);
            if (0..=FIVE_HOURS_SECS).contains(&age) {
                self.tokens_5h = self.tokens_5h.saturating_add(total);
            }
            if (0..=SEVEN_DAYS_SECS).contains(&age) {
                self.tokens_7d = self.tokens_7d.saturating_add(total);
            }
            if self.updated_ts.is_none_or(|prev| event_ts > prev) {
                self.updated_ts = Some(event_ts);
                self.updated_at = raw_ts.map(str::to_owned);
            }
        }
    }
}

#[derive(Default)]
struct CodexLimitSnapshot {
    ts: i64,
    updated_at: Option<String>,
    primary: Option<RateLimitWindow>,
    secondary: Option<RateLimitWindow>,
    plan_type: Option<String>,
}

pub fn discover_usage(
    filter: SourceFilter,
    codex_dir: Option<&Path>,
    antigravity_dir: Option<&Path>,
    now_secs: i64,
) -> Vec<ModelUsage> {
    let mut totals: BTreeMap<(&'static str, String), Accumulator> = BTreeMap::new();
    let mut latest_codex_limit: Option<CodexLimitSnapshot> = None;

    if matches!(filter, SourceFilter::All | SourceFilter::Codex)
        && let Some(dir) = codex_dir.filter(|d| d.is_dir())
    {
        for entry in WalkDir::new(dir).into_iter().filter_map(Result::ok) {
            let path = entry.path();
            if entry.file_type().is_file()
                && path.extension().and_then(|e| e.to_str()) == Some("jsonl")
            {
                scan_codex_usage(path, now_secs, &mut totals, &mut latest_codex_limit);
            }
        }
    }

    if matches!(filter, SourceFilter::All | SourceFilter::Gemini)
        && let Some(dir) = default_gemini_dir().filter(|dir| dir.is_dir())
    {
        for path in gemini::recordings(&dir) {
            if let Ok(recording) = gemini::read_recording(&path) {
                for message in recording.messages {
                    let Some(model) = message["model"].as_str() else { continue };
                    let Some(tokens) = message["tokens"].as_object() else { continue };
                    let count = |name| tokens.get(name).and_then(Value::as_i64).unwrap_or(0).max(0);
                    let timestamp = message["timestamp"].as_str();
                    totals.entry(("gemini", model.to_owned())).or_default().add(
                        count("input"), count("cached"), count("output"), count("total"),
                        timestamp.and_then(parse_rfc3339_secs), timestamp, now_secs,
                    );
                }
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
                scan_antigravity_usage(path, now_secs, &mut totals);
            }
        }
    }

    let agy_limits = if matches!(filter, SourceFilter::All | SourceFilter::Antigravity) {
        fetch_agy_limits()
    } else {
        (None, None)
    };

    totals
        .into_iter()
        .map(|((source_str, model), acc)| {
            let source = match source_str {
                "codex" => Source::Codex,
                "antigravity" => Source::Antigravity,
                _ => Source::Gemini,
            };
            let (primary_limit, secondary_limit, plan_type, limit_updated) =
                if source == Source::Codex {
                    latest_codex_limit
                        .as_ref()
                        .map(|s| {
                            (
                                s.primary.clone(),
                                s.secondary.clone(),
                                s.plan_type.clone(),
                                s.updated_at.clone(),
                            )
                        })
                        .unwrap_or((None, None, None, None))
                } else if source == Source::Antigravity {
                    (agy_limits.0.clone(), agy_limits.1.clone(), None, None)
                } else {
                    (None, None, None, None)
                };
            ModelUsage {
                source,
                model,
                input_tokens: acc.input_tokens,
                cached_tokens: acc.cached_tokens,
                output_tokens: acc.output_tokens,
                total_tokens: acc.total_tokens,
                tokens_5h: acc.tokens_5h,
                tokens_7d: acc.tokens_7d,
                primary_limit,
                secondary_limit,
                plan_type,
                updated_at: limit_updated.or(acc.updated_at),
            }
        })
        .collect()
}

fn scan_codex_usage(
    path: &Path,
    now_secs: i64,
    totals: &mut BTreeMap<(&'static str, String), Accumulator>,
    latest_limit: &mut Option<CodexLimitSnapshot>,
) {
    let Ok(file) = File::open(path) else { return };
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let entry_type = value.get("type").and_then(Value::as_str).unwrap_or("");
        let raw_ts = value.get("timestamp").and_then(Value::as_str);
        let ts = raw_ts.and_then(parse_rfc3339_secs);
        let payload = value.get("payload").unwrap_or(&Value::Null);

        if entry_type == "token_usage_record" {
            let Some(model) = payload.get("model").and_then(Value::as_str) else {
                continue;
            };
            let usage = payload.get("usage").unwrap_or(&Value::Null);
            let input = read_i64(usage, "input_tokens");
            let cached = read_i64(usage, "cached_input_tokens");
            let output = read_i64(usage, "output_tokens");
            let total = usage
                .get("total_tokens")
                .and_then(Value::as_i64)
                .unwrap_or_else(|| input.saturating_add(output));
            totals
                .entry(("codex", model.to_owned()))
                .or_default()
                .add(input, cached, output, total, ts, raw_ts, now_secs);
        } else if entry_type == "event_msg"
            && payload.get("type").and_then(Value::as_str) == Some("token_count")
            && let Some(limits) = payload.get("rate_limits").filter(|v| v.is_object())
            && let Some(event_ts) = ts
            && latest_limit.as_ref().is_none_or(|prev| event_ts >= prev.ts)
        {
            *latest_limit = Some(CodexLimitSnapshot {
                ts: event_ts,
                updated_at: raw_ts.map(str::to_owned),
                primary: parse_limit_window(limits.get("primary")),
                secondary: parse_limit_window(limits.get("secondary")),
                plan_type: limits
                    .get("plan_type")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            });
        }
    }
}

fn scan_antigravity_usage(
    path: &Path,
    now_secs: i64,
    totals: &mut BTreeMap<(&'static str, String), Accumulator>,
) {
    let Ok(file) = File::open(path) else { return };
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) != Some("PLANNER_RESPONSE") {
            continue;
        }
        let Some(model) = value.get("model").and_then(Value::as_str) else {
            continue;
        };
        let input = read_i64(&value, "input_tokens");
        let cached = read_i64(&value, "cache_read_tokens");
        let output = read_i64(&value, "output_tokens");
        let total = input.saturating_add(cached).saturating_add(output);
        let raw_ts = value.get("created_at").and_then(Value::as_str);
        let ts = raw_ts.and_then(parse_rfc3339_secs);
        totals
            .entry(("antigravity", model.to_owned()))
            .or_default()
            .add(input, cached, output, total, ts, raw_ts, now_secs);
    }
}

fn fetch_agy_limits() -> (Option<RateLimitWindow>, Option<RateLimitWindow>) {
    use std::{
        io::Read,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };

    let mut candidates = vec![std::path::PathBuf::from("agy")];
    if let Some(home) = std::env::var_os("HOME") {
        candidates.push(std::path::PathBuf::from(home).join(".local/bin/agy"));
    }
    let timeout = Duration::from_secs(10);
    for bin in candidates {
        let Ok(mut child) = Command::new(&bin)
            .args(["usage", "--json"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
        else {
            continue;
        };
        let deadline = Instant::now() + timeout;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
            }
        };
        if let Some(status) = status
            && status.success()
            && let Some(mut stdout) = child.stdout.take()
        {
            let mut text = String::new();
            if stdout.read_to_string(&mut text).is_ok() {
                return parse_agy_usage_json(&text);
            }
        }
        return (None, None);
    }
    (None, None)
}

fn parse_agy_usage_json(raw: &str) -> (Option<RateLimitWindow>, Option<RateLimitWindow>) {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return (None, None);
    };
    let Some(groups) = value
        .pointer("/command/data/groups")
        .and_then(Value::as_array)
    else {
        return (None, None);
    };
    let mut primary = None;
    let mut secondary = None;
    for group in groups {
        let Some(buckets) = group.get("buckets").and_then(Value::as_array) else {
            continue;
        };
        for bucket in buckets {
            let Some(remaining_fraction) = bucket
                .get("remaining_fraction")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
            else {
                continue;
            };
            let remaining_percent = (remaining_fraction * 100.0).clamp(0.0, 100.0);
            let used_percent = (100.0 - remaining_percent).clamp(0.0, 100.0);
            let resets_at = bucket
                .get("reset_time")
                .and_then(Value::as_str)
                .and_then(parse_rfc3339_secs);
            match bucket.get("window").and_then(Value::as_str) {
                Some("5h") => {
                    primary = Some(RateLimitWindow {
                        window_minutes: 300,
                        used_percent,
                        remaining_percent,
                        resets_at,
                    });
                }
                Some("weekly") => {
                    secondary = Some(RateLimitWindow {
                        window_minutes: 10080,
                        used_percent,
                        remaining_percent,
                        resets_at,
                    });
                }
                _ => {}
            }
        }
    }
    (primary, secondary)
}

fn parse_limit_window(value: Option<&Value>) -> Option<RateLimitWindow> {
    let obj = value?;
    let window_minutes = obj.get("window_minutes")?.as_i64()?;
    let used_percent = obj.get("used_percent")?.as_f64()?;
    if !used_percent.is_finite() {
        return None;
    }
    Some(RateLimitWindow {
        window_minutes,
        used_percent,
        remaining_percent: (100.0 - used_percent).clamp(0.0, 100.0),
        resets_at: obj.get("resets_at").and_then(Value::as_i64),
    })
}

fn read_i64(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0).max(0)
}

fn parse_rfc3339_secs(raw: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.timestamp())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregates_codex_and_antigravity_usage_and_limits() {
        let root = std::env::temp_dir().join(format!("synapse-usage-test-{}", std::process::id()));
        let codex = root.join("codex");
        let ag = root.join("ag/conv-1/.system_generated/logs");
        std::fs::create_dir_all(&codex).unwrap();
        std::fs::create_dir_all(&ag).unwrap();

        let now = DateTime::parse_from_rfc3339("2026-12-28T12:00:00Z")
            .unwrap()
            .timestamp();

        std::fs::write(
            codex.join("r1.jsonl"),
            concat!(
                r#"{"timestamp":"2026-12-28T11:00:00Z","type":"token_usage_record","payload":{"model":"gpt-6.2-sol","usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":20,"total_tokens":120}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-20T00:00:00Z","type":"token_usage_record","payload":{"model":"gpt-6.2-sol","usage":{"input_tokens":50,"cached_input_tokens":0,"output_tokens":10,"total_tokens":60}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-28T11:05:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":79.0,"window_minutes":300,"resets_at":1798452387},"secondary":{"used_percent":12.0,"window_minutes":10080,"resets_at":1799039187},"plan_type":"plus"}}}"#,
                "\n"
            ),
        )
        .unwrap();

        std::fs::write(
            ag.join("transcript.jsonl"),
            concat!(
                r#"{"type":"PLANNER_RESPONSE","model":"gemini-helium-medium","input_tokens":200,"cache_read_tokens":500,"output_tokens":50,"created_at":"2026-12-28T10:00:00Z"}"#,
                "\n"
            ),
        )
        .unwrap();

        let report = discover_usage(SourceFilter::All, Some(&codex), Some(&root.join("ag")), now);
        assert_eq!(report.len(), 2);

        let codex_row = report.iter().find(|r| r.source == Source::Codex).unwrap();
        assert_eq!(codex_row.total_tokens, 180);
        assert_eq!(codex_row.tokens_5h, 120);
        assert_eq!(codex_row.tokens_7d, 120);
        assert_eq!(codex_row.primary_limit.as_ref().unwrap().remaining_percent, 21.0);
        assert_eq!(codex_row.secondary_limit.as_ref().unwrap().remaining_percent, 88.0);
        assert_eq!(codex_row.plan_type.as_deref(), Some("plus"));

        let ag_row = report.iter().find(|r| r.source == Source::Antigravity).unwrap();
        assert_eq!(ag_row.total_tokens, 750);
        assert_eq!(ag_row.tokens_5h, 750);
        assert!(ag_row.primary_limit.is_none());

        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn parses_agy_usage_json_windows() {
        let raw = r#"{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"weekly","remaining_fraction":0.88,"reset_time":"2027-01-03T03:33:25Z"},{"window":"5h","remaining_fraction":0.86,"reset_time":"2026-12-28T11:55:14Z"}]}]}}}"#;
        let (primary, secondary) = parse_agy_usage_json(raw);
        let p = primary.unwrap();
        let s = secondary.unwrap();
        assert_eq!(p.window_minutes, 300);
        assert!((p.remaining_percent - 86.0).abs() < 0.01);
        assert!((p.used_percent - 14.0).abs() < 0.01);
        assert!(p.resets_at.is_some());
        assert_eq!(s.window_minutes, 10080);
        assert!((s.remaining_percent - 88.0).abs() < 0.01);
        assert!((s.used_percent - 12.0).abs() < 0.01);
        assert!(s.resets_at.is_some());
    }
}
