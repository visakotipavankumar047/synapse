"use client";

import { useEffect, useState } from "react";
import { ArrowDownToLine, Check, Copy, Plug } from "lucide-react";
import Link from "next/link";
import { apiFetch, sourceLabel, sources, type Analytics, type SessionSummary, type Source } from "@/lib/api";
import { LocalConnection } from "./local-connection";
import ServiceStatus from "./service-status";
import { PageTitle, PanelTitle, ProviderIcon, ViewLink } from "./shared";

export function Integrations() {
  const [stats, setStats] = useState<Analytics | null>(null);
  const [source, setSource] = useState<Source>("codex");
  const [externalId, setExternalId] = useState("");
  const [project, setProject] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [imported, setImported] = useState<SessionSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const [importCopyStatus, setImportCopyStatus] = useState("");
  const command = "python services/ai-engine/mcp_server.py";
  const importCommand = "npm run import:agents";

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<Analytics>("/analytics", { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setStats(data);
      })
      .catch(() => {
        // ServiceStatus already displays API connectivity.
      });
    return () => controller.abort();
  }, [imported]);

  async function importSession(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setImportError(null);
    setImported(null);
    try {
      const created = await apiFetch<SessionSummary>("/sessions", {
        method: "POST",
        body: JSON.stringify({
          source,
          external_id: externalId.trim(),
          project: project.trim(),
          title: title.trim(),
          messages: [{ id: "m1", role: "user", content: content.trim() }],
        }),
      });
      setImported(created);
      setExternalId("");
      setTitle("");
      setContent("");
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function copyCommand(text: string, setStatus: (status: string) => void) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied");
    } catch {
      setStatus("Select the text to copy");
    }
  }

  return <>
    <PageTitle title="Integrations" description="Import sessions directly into SQLite via the Synapse API and check service health." />
    <div className="overview-grid integrations-grid">
      <div className="detail-aside">
        <section className="dash-panel">
          <PanelTitle title="Agent sources" description="Recorded sessions stored in SQLite" />
          <div className="integration-list">
            {sources.map((entry) => {
              const count = stats?.[`${entry}_sessions`];
              return <div className="integration-row" key={entry}>
                <ProviderIcon source={entry} size={19} />
                <div><strong>{sourceLabel(entry)}</strong><small>{count === undefined ? "Session count unavailable" : `${count} recorded sessions`}</small></div>
              </div>;
            })}
          </div>
        </section>
        <section className="dash-panel" aria-label="Import local agent sessions">
          <PanelTitle title="Import local agent sessions" description="Run from the Synapse repository to import Codex and Antigravity sessions from Nessie." />
          <div className="mcp-box">
            <div className="copy-command"><code>{importCommand}</code><button className="dash-button" onClick={() => copyCommand(importCommand, setImportCopyStatus)} aria-label="Copy agent import command"><Copy size={15} aria-hidden="true" /></button></div>
            <span role="status">{importCopyStatus}</span>
          </div>
        </section>
        <section className="dash-panel" id="import">
          <PanelTitle title="Import session" description="Send a session record to POST /api/sessions." />
          <form className="sample-import" onSubmit={importSession}>
            <label><span>Agent source</span><select value={source} onChange={(event) => setSource(event.target.value as Source)}>{sources.map((entry) => <option key={entry} value={entry}>{sourceLabel(entry)}</option>)}</select></label>
            <label><span>External ID</span><input required value={externalId} onChange={(event) => setExternalId(event.target.value)} placeholder="session-001" /></label>
            <label><span>Project</span><input required value={project} onChange={(event) => setProject(event.target.value)} placeholder="synapse" /></label>
            <label><span>Title</span><input required value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Session title" /></label>
            <label><span>Message</span><textarea required rows={3} value={content} onChange={(event) => setContent(event.target.value)} placeholder="First transcript message…" /></label>
            <div className="import-actions">
              <button className="dash-button primary" disabled={submitting}><ArrowDownToLine size={16} aria-hidden="true" />{submitting ? "Importing…" : "Import session"}</button>
              {imported && <ViewLink href={`/sessions/${imported.id}`}>Open session</ViewLink>}
            </div>
            {importError && <p className="panel-copy" role="alert">{importError}</p>}
            {imported && <div role="status" className="import-success"><Check size={16} aria-hidden="true" />Saved to <Link href="/sessions">Sessions</Link>.</div>}
          </form>
        </section>
      </div>
      <div className="detail-aside">
        <LocalConnection />
        <ServiceStatus />
        <section className="dash-panel">
          <PanelTitle title="MCP" description="Local stdio connection" />
          <div className="mcp-box"><p><Plug size={17} aria-hidden="true" />The <code>synapse_health</code> tool checks both services.</p><div className="copy-command"><code>{command}</code><button className="dash-button" onClick={() => copyCommand(command, setCopyStatus)} aria-label="Copy MCP command"><Copy size={15} aria-hidden="true" /></button></div><span role="status">{copyStatus}</span></div>
        </section>
      </div>
    </div>
  </>;
}
