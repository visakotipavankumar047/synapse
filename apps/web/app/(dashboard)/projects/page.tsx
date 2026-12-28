"use client";

import { useEffect, useState } from "react";
import { FolderGit2 } from "lucide-react";
import { apiFetch, sourceLabel, sources, type Project, type Source } from "@/lib/api";
import { Empty, PageTitle, ViewLink } from "@/components/dashboard/shared";

export default function Projects() {
  const [source, setSource] = useState<"" | Source>("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const query = source ? `?source=${encodeURIComponent(source)}` : "";
    apiFetch<Project[]>(`/projects${query}`, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) {
          setProjects(data);
          setError(null);
        }
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [source]);

  function changeSource(next: "" | Source) {
    setLoading(true);
    setSource(next);
  }

  return <>
    <PageTitle title="Projects" description="Explore agent activity and captured decisions by repository." />
    <div className="knowledge-toolbar">
      <div className="view-toggle" aria-label="Filter projects by agent">
        <button type="button" aria-pressed={source === ""} onClick={() => changeSource("")}>All agents</button>
        {sources.map((entry) => (
          <button key={entry} type="button" aria-pressed={source === entry} onClick={() => changeSource(entry)}>
            {sourceLabel(entry)}
          </button>
        ))}
      </div>
    </div>
    <section className="dash-panel project-list" aria-label="Repositories">
      {error ? (
        <Empty title="Could not load projects">{error}</Empty>
      ) : loading ? (
        <Empty title="Loading projects…">Fetching projects from Synapse API.</Empty>
      ) : projects.length ? (
        projects.map((project) => (
          <article key={project.name} className="project-entry">
            <span className="project-icon"><FolderGit2 size={22} aria-hidden="true" /></span>
            <div><h2>{project.name}</h2><p>{source ? `${sourceLabel(source)} sessions in SQLite.` : "Recorded in SQLite via Synapse API."}</p></div>
            <dl><div><dt>Sessions</dt><dd>{project.sessions}</dd></div><div><dt>Decisions</dt><dd>{project.decisions}</dd></div></dl>
            <ViewLink href={`/sessions?project=${encodeURIComponent(project.name)}${source ? `&source=${encodeURIComponent(source)}` : ""}`}>View sessions</ViewLink>
          </article>
        ))
      ) : (
        <Empty title="No matching projects">{source ? `No ${sourceLabel(source)} projects found.` : "Import a session through the API or Integrations page to create a project."}</Empty>
      )}
    </section>
  </>;
}
