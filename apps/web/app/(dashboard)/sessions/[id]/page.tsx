"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, BookOpen, MessageSquare, Sparkles, Terminal } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { apiFetch, formatDate, formatTime, type Extraction, type Session } from "@/lib/api";
import { AnalysisLabel, Empty, PageTitle, PanelTitle, SessionStats, ViewLink } from "@/components/dashboard/shared";

export default function SessionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<Session>(`/sessions/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setSession(data);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id]);

  async function extractDecisions() {
    if (!session) return;
    setExtracting(true);
    setExtractError(null);
    try {
      const extraction = await apiFetch<Extraction>(`/sessions/${encodeURIComponent(session.id)}/extract`, { method: "POST" });
      setSession({ ...session, analyzed: true, extraction });
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : "Extraction failed.");
    } finally {
      setExtracting(false);
    }
  }

  if (loading) {
    return <><Link className="back-link" href="/sessions"><ArrowLeft size={16} aria-hidden="true" /> All sessions</Link><PageTitle title="Session" description="Loading execution trace…" /></>;
  }

  if (error || !session) {
    return <>
      <Link className="back-link" href="/sessions"><ArrowLeft size={16} aria-hidden="true" /> All sessions</Link>
      <section className="dash-panel"><Empty title="Session unavailable">{error ?? "Session was not found."}</Empty></section>
    </>;
  }

  const decisions = session.extraction?.decisions ?? [];

  return <>
    <Link className="back-link" href="/sessions"><ArrowLeft size={16} aria-hidden="true" /> All sessions</Link>
    <PageTitle title={session.title} description={`${session.external_id} · ${session.project} · ${formatDate(session.imported_at)} at ${formatTime(session.imported_at)} UTC`}>
      <AnalysisLabel analyzed={session.analyzed} />
      {!session.extraction && (
        <button className="dash-button primary" onClick={extractDecisions} disabled={extracting}>
          <Sparkles size={15} aria-hidden="true" />{extracting ? "Extracting…" : "Extract decisions"}
        </button>
      )}
    </PageTitle>
    {extractError && <p className="panel-copy" role="alert">{extractError}</p>}
    <section className="dash-panel"><SessionStats session={session} /></section>
    <div className="overview-grid detail-grid">
      <section className="dash-panel">
        <PanelTitle title="Transcript" description={`${session.messages.length} recorded messages`} />
        <ol className="timeline">
          {session.messages.map((message) => {
            const Icon = message.role === "tool" ? Terminal : MessageSquare;
            return (
              <li key={message.id}>
                <span className="timeline-icon"><Icon size={16} aria-hidden="true" /></span>
                <div><div className="timeline-title"><strong>{message.role}</strong><small>{message.id}</small></div><p>{message.content}</p></div>
              </li>
            );
          })}
        </ol>
      </section>
      <div className="detail-aside">
        <section className="dash-panel">
          <PanelTitle title="Summary" />
          <p className="panel-copy">{session.extraction?.summary ?? "No AI summary extracted yet."}</p>
        </section>
        <section className="dash-panel">
          <PanelTitle title="Extracted decisions" />
          {decisions.length ? (
            <ul className="decision-preview">
              {decisions.map((decision, index) => (
                <li key={`${session.id}-${index}`}>
                  <Link href={`/knowledge#${session.id}-${index}`}>
                    <span className="decision-icon"><BookOpen size={15} /></span>
                    <span><strong>{decision.title}</strong><small>{decision.rationale}</small></span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="panel-copy">This session has no extracted decisions.</p>
          )}
          <div className="agent-panel-footer"><ViewLink href="/knowledge">Browse knowledge</ViewLink></div>
        </section>
      </div>
    </div>
  </>;
}
