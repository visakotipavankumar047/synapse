import Link from "next/link";
import { ArrowDownToLine, ArrowRight, ArrowUpRight, CircleCheck, CircleDot, FileText, Sparkles, Terminal, Workflow } from "lucide-react";
import { formatDate, formatTime, sourceLabel, type Session, type SessionSummary, type Source } from "@/lib/api";

export function PageTitle({ title, description, children }: { title: string; description: string; children?: React.ReactNode }) {
  return (
    <div className="page-title">
      <div><h1>{title}</h1><p>{description}</p></div>
      {children && <div className="page-actions">{children}</div>}
    </div>
  );
}

const providerIcons = { codex: Terminal, gemini: Sparkles, antigravity: Workflow };

export function ProviderIcon({ source, size = 14 }: { source: Source; size?: number }) {
  const Icon = providerIcons[source];
  return <span className={`provider-icon provider-${source}`}><Icon size={size} aria-hidden="true" /></span>;
}

export function ProviderLabel({ source, icon = true }: { source: Source; icon?: boolean }) {
  return (
    <span className="provider-label">
      {icon && <ProviderIcon source={source} />}
      {sourceLabel(source)}
    </span>
  );
}

export function AnalysisLabel({ analyzed }: { analyzed: boolean }) {
  const label = analyzed ? "Analyzed" : "Pending";
  const Icon = analyzed ? CircleCheck : CircleDot;
  return <span className="outcome" data-outcome={analyzed ? "Completed" : "In progress"}><Icon size={13} aria-hidden="true" />{label}</span>;
}

export function PanelTitle({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) {
  return <div className="panel-title"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{children}</div>;
}

export function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="empty-state"><FileText size={22} aria-hidden="true" /><h3>{title}</h3><p>{children}</p></div>;
}

export function SessionTable({ entries }: { entries: SessionSummary[] }) {
  if (!entries.length) return <Empty title="No sessions yet">Import a session through the API or Integrations page.</Empty>;
  return (
    <div className="table-scroll" role="region" aria-label="Session records">
      <table className="session-table">
        <thead><tr><th scope="col">Session</th><th scope="col">Agent</th><th scope="col">Imported</th><th scope="col">External ID</th><th scope="col">Analysis</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
        <tbody>
          {entries.map((session) => (
            <tr key={session.id}>
              <td><Link className="session-name" href={`/sessions/${session.id}`}>{session.title}</Link><span className="table-secondary">{session.project} <span aria-hidden="true">·</span> {session.id.slice(0, 8)}</span></td>
              <td><ProviderLabel source={session.source} /></td>
              <td><span className="table-date">{formatDate(session.imported_at)}</span><span className="table-secondary">{formatTime(session.imported_at)} UTC</span></td>
              <td className="numeric">{session.external_id}</td>
              <td><AnalysisLabel analyzed={session.analyzed} /></td>
              <td><Link aria-label={`Open ${session.title}`} className="row-arrow" href={`/sessions/${session.id}`}><ArrowUpRight size={16} /></Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ViewLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link className="view-link" href={href}>{children}<ArrowRight size={15} aria-hidden="true" /></Link>;
}

export function ImportLink() {
  return <Link href="/integrations#import" className="dash-button primary"><ArrowDownToLine size={17} aria-hidden="true" />Import session</Link>;
}

export function SessionStats({ session }: { session: Session }) {
  return <dl className="detail-metrics">
    <div><dt>Messages</dt><dd>{session.messages.length}</dd></div>
    <div><dt>Decisions</dt><dd>{session.extraction?.decisions.length ?? 0}</dd></div>
    <div><dt>Project</dt><dd>{session.project}</dd></div>
    <div><dt>Agent</dt><dd><ProviderLabel source={session.source} /></dd></div>
  </dl>;
}
