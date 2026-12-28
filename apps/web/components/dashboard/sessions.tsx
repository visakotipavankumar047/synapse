"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { apiFetch, sourceLabel, sources, type Project, type SessionSummary } from "@/lib/api";
import { Empty, ImportLink, PageTitle, SessionTable } from "./shared";

const pageSize = 12;

export function Sessions() {
  const params = useSearchParams();
  const requestedProject = params.get("project") ?? "";
  const requestedSource = params.get("source") ?? "";
  return <SessionList key={`${requestedProject}:${requestedSource}`} initialProject={requestedProject} initialSource={requestedSource} />;
}

function SessionList({ initialProject, initialSource }: { initialProject: string; initialSource: string }) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState({ query: "", source: initialSource, project: initialProject, status: "" });
  const [page, setPage] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      apiFetch<SessionSummary[]>("/sessions?limit=100", { signal: controller.signal }),
      apiFetch<Project[]>("/projects", { signal: controller.signal }),
    ])
      .then(([sessionData, projectData]) => {
        if (controller.signal.aborted) return;
        setSessions(sessionData);
        setProjects(projectData);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  function change(name: keyof typeof filters, value: string) {
    setFilters({ ...filters, [name]: value });
    setPage(0);
  }

  const term = filters.query.trim().toLowerCase();
  const matching = sessions.filter((session) =>
    (!term || `${session.title} ${session.id} ${session.external_id} ${session.project}`.toLowerCase().includes(term)) &&
    (!filters.source || session.source === filters.source) &&
    (!filters.project || session.project === filters.project) &&
    (!filters.status || (filters.status === "analyzed" ? session.analyzed : !session.analyzed)),
  );
  const start = page * pageSize;

  return <>
    <PageTitle title="Sessions" description="Inspect recorded agent runs stored in SQLite."><ImportLink /></PageTitle>
    <section className="dash-panel">
      <div className="table-toolbar">
        <label className="search-field"><Search size={17} aria-hidden="true" /><span className="sr-only">Filter sessions</span><input value={filters.query} onChange={(event) => change("query", event.target.value)} placeholder="Find a session…" /></label>
        <label className="filter-control"><span className="sr-only">Agent</span><select value={filters.source} onChange={(event) => change("source", event.target.value)}><option value="">All agents</option>{sources.map((source) => <option key={source} value={source}>{sourceLabel(source)}</option>)}</select></label>
        <label className="filter-control"><span className="sr-only">Project</span><select value={filters.project} onChange={(event) => change("project", event.target.value)}><option value="">All projects</option>{projects.map((project) => <option key={project.name} value={project.name}>{project.name}</option>)}</select></label>
        <label className="filter-control"><span className="sr-only">Analysis</span><select value={filters.status} onChange={(event) => change("status", event.target.value)}><option value="">All statuses</option><option value="analyzed">Analyzed</option><option value="pending">Pending</option></select></label>
      </div>
      {error ? <Empty title="Could not load sessions">{error}</Empty> : loading ? <Empty title="Loading sessions…">Fetching records from Synapse API.</Empty> : <SessionTable entries={matching.slice(start, start + pageSize)} />}
      <div className="pagination">
        <span aria-live="polite">{matching.length ? `${start + 1}–${Math.min(start + pageSize, matching.length)} of ${matching.length} sessions` : "0 sessions"}</span>
        <div>
          <button className="dash-button" onClick={() => setPage(page - 1)} disabled={!page}><ArrowLeft size={15} aria-hidden="true" />Previous</button>
          <button className="dash-button" onClick={() => setPage(page + 1)} disabled={start + pageSize >= matching.length}>Next<ArrowRight size={15} aria-hidden="true" /></button>
        </div>
      </div>
    </section>
  </>;
}
