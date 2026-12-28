"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, ArrowUpRight, Search as SearchIcon, X } from "lucide-react";
import Link from "next/link";
import { apiFetch, type SearchMode, type SearchResponse } from "@/lib/api";
import { Empty, PageTitle } from "./shared";

const modes: { value: SearchMode; label: string }[] = [
  { value: "keyword", label: "Keyword" },
  { value: "semantic", label: "Semantic" },
  { value: "hybrid", label: "Hybrid" },
];

export function WorkspaceSearch() {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<SearchMode>("keyword");
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus({ preventScroll: true }), []);

  async function runSearch(event?: React.FormEvent) {
    event?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setResult(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch<SearchResponse>("/search", {
        method: "POST",
        body: JSON.stringify({ query: trimmed, mode, limit: 10 }),
      });
      setResult(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed.");
      setResult(null);
    } finally {
      setLoading(false);
    }
  }

  return <>
    <PageTitle title="Search" description="Search recorded sessions and extracted decisions through the Synapse API." />
    <section className="dash-panel search-panel" aria-label="Workspace search">
      <form onSubmit={runSearch} style={{ display: "contents" }}>
        <label className="search-field workspace-query">
          <SearchIcon size={21} aria-hidden="true" />
          <span className="sr-only">Search sessions and decisions</span>
          <input
            id="workspace-search"
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search sessions and decisions…"
          />
        </label>
        {query && (
          <button type="button" className="dash-button clear-query" aria-label="Clear search" onClick={() => { setQuery(""); setResult(null); setError(null); input.current?.focus(); }}>
            <X size={16} />
          </button>
        )}
      </form>
    </section>
    <div className="search-controls">
      <div className="view-toggle" aria-label="Search mode">
        {modes.map((item) => (
          <button key={item.value} type="button" aria-pressed={mode === item.value} onClick={() => setMode(item.value)}>{item.label}</button>
        ))}
      </div>
      {result && <span aria-live="polite">{result.hits.length} results · {result.sessions_considered} sessions checked</span>}
    </div>
    <section className="dash-panel search-results" aria-label="Search results">
      {error ? (
        <Empty title="Search failed">{error}</Empty>
      ) : loading ? (
        <Empty title="Searching…">Querying Synapse API and AI engine.</Empty>
      ) : !result ? (
        <Empty title="Find a session or decision">Enter a query and press Enter to search database records.</Empty>
      ) : !result.hits.length ? (
        <Empty title="No matching results">Try a different query or switch search mode.</Empty>
      ) : (
        result.hits.map((hit) => (
          <Link className="search-result" key={hit.id} href={`/sessions/${hit.id}`}>
            <span className="decision-icon"><Activity size={17} aria-hidden="true" /></span>
            <span>
              <small>Session · score {hit.score.toFixed(3)}</small>
              <strong>{hit.title}</strong>
              {hit.snippet && <span>{hit.snippet}</span>}
            </span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        ))
      )}
    </section>
  </>;
}
