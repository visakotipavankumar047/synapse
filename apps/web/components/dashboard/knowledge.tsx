"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { BookOpen, ChevronDown, GitFork, List, Terminal } from "lucide-react";
import Link from "next/link";
import { apiFetch, decisionAnchor, type Project, type SavedDecision, type SessionSummary } from "@/lib/api";
import { Empty, PageTitle, PanelTitle, ViewLink } from "./shared";

function subscribeToHash(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}

export function Knowledge() {
  const [view, setView] = useState<"list" | "graph">("list");
  const [project, setProject] = useState("");
  const [selected, setSelected] = useState("");
  const [decisions, setDecisions] = useState<SavedDecision[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash.slice(1), () => "");

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      apiFetch<SavedDecision[]>("/decisions?limit=100", { signal: controller.signal }),
      apiFetch<SessionSummary[]>("/sessions?limit=100", { signal: controller.signal }),
      apiFetch<Project[]>("/projects", { signal: controller.signal }),
    ])
      .then(([decisionData, sessionData, projectData]) => {
        if (controller.signal.aborted) return;
        setDecisions(decisionData);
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

  const records = decisions
    .map((decision, index) => ({ decision, id: decisionAnchor(decision, index) }))
    .filter(({ decision }) => !project || decision.project === project);
  const focused = records.find((entry) => entry.id === selected) ?? records[0];
  const source = sessions.find((session) => session.id === focused?.decision.session_id);

  return <>
    <PageTitle title="Knowledge" description="Find the decisions behind your code, with rationale and links to the sessions that produced them." />
    <div className="knowledge-toolbar">
      <div className="view-toggle" aria-label="Knowledge view">
        <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}><List size={16} aria-hidden="true" />Decisions</button>
        <button type="button" aria-pressed={view === "graph"} onClick={() => setView("graph")}><GitFork size={16} aria-hidden="true" />Graph</button>
      </div>
      <label className="filter-control"><span className="sr-only">Filter decisions by project</span><select value={project} onChange={(event) => setProject(event.target.value)}><option value="">All projects</option>{projects.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}</select></label>
    </div>
    {error ? (
      <section className="dash-panel"><Empty title="Could not load decisions">{error}</Empty></section>
    ) : loading ? (
      <section className="dash-panel"><Empty title="Loading decisions…">Fetching extracted decisions from Synapse API.</Empty></section>
    ) : view === "list" ? (
      <section className="dash-panel decision-list" aria-label="Engineering decisions">
        {records.length ? records.map(({ decision, id }) => (
          <details key={id} id={id} open={(hash || records[0].id) === id}>
            <summary><span className="decision-icon"><BookOpen size={18} aria-hidden="true" /></span><span><strong>{decision.title}</strong><small>{decision.project} · {decision.session_id.slice(0, 8)}</small></span><ChevronDown className="decision-chevron" size={15} aria-hidden="true" /></summary>
            <div className="decision-detail">
              <p><strong>Rationale</strong>{decision.rationale}</p>
              {decision.alternatives.length > 0 && <p><strong>Alternatives considered</strong>{decision.alternatives.join(" · ")}</p>}
              <ViewLink href={`/sessions/${decision.session_id}`}>Open source session</ViewLink>
            </div>
          </details>
        )) : <Empty title="No decisions yet">Extract decisions from a recorded session to populate knowledge.</Empty>}
      </section>
    ) : (
      <section className="dash-panel">
        <PanelTitle title="Decision graph" description="Select a decision to see its project and source session." />
        {focused && source ? <div className="knowledge-graph">
          <div className="graph-options">{records.map(({ decision, id }) => <button key={id} className="dash-button" aria-pressed={focused.id === id} onClick={() => setSelected(id)}>{decision.title}</button>)}</div>
          <div className="graph-branch" aria-label="Project, decision, and source session">
            <Link className="graph-node" href={`/sessions?project=${encodeURIComponent(focused.decision.project)}`}><GitFork size={17} /><span><small>Project</small><strong>{focused.decision.project}</strong></span></Link>
            <div className="graph-node is-center"><BookOpen size={17} /><span><small>Decision</small><strong>{focused.decision.title}</strong></span></div>
            <Link className="graph-node" href={`/sessions/${source.id}`}><Terminal size={17} /><span><small>Source session</small><strong>{source.title}</strong></span></Link>
          </div>
          <p className="graph-rationale">{focused.decision.rationale}</p>
        </div> : <Empty title="No connections">Extract decisions from imported sessions to view the graph.</Empty>}
      </section>
    )}
  </>;
}
