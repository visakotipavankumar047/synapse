"use client";

import { useEffect, useState } from "react";
import { Activity, BookOpen, CalendarDays, CheckCircle2, Layers3 } from "lucide-react";
import Link from "next/link";
import { connectorApprovalUrl, usesLocalConnector } from "@/lib/companion";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  activityFor,
  ApiError,
  apiFetch,
  compact,
  decisionAnchor,
  sourceLabel,
  sources,
  type Analytics,
  type ModelUsage,
  type Project,
  type RateLimitWindow,
  type SavedDecision,
  type SessionSummary,
  type UsageReport,
} from "@/lib/api";
import { Empty, ImportLink, PageTitle, PanelTitle, ProviderLabel, SessionTable, ViewLink } from "./shared";
import { LocalConnection } from "./local-connection";

const colors = { codex: "#355ce8", gemini: "#9270d9", antigravity: "#128579" };

function formatLimit(window: RateLimitWindow | null): string {
  if (!window) return "Not recorded";
  const pct = `${Math.round(window.remaining_percent)}% left`;
  if (!window.resets_at) return pct;
  const date = new Date(window.resets_at * 1000);
  const reset = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date);
  return `${pct} · resets ${reset} UTC`;
}

function ModelUsagePanel({ models }: { models: ModelUsage[] }) {
  return (
    <section className="dash-panel analytics-projects">
      <PanelTitle
        title="Model usage & limits"
        description="Token totals per model with 5h and weekly quota remaining (when reported locally)"
      />
      {models.length ? (
        <div className="table-scroll" role="region" aria-label="Model token usage and limits">
          <table className="session-table">
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col">Agent</th>
                <th scope="col">5h tokens</th>
                <th scope="col">7d tokens</th>
                <th scope="col">Total tokens</th>
                <th scope="col">5h limit</th>
                <th scope="col">Weekly limit</th>
              </tr>
            </thead>
            <tbody>
              {models.map((entry) => (
                <tr key={`${entry.source}-${entry.model}`}>
                  <td>
                    <span className="session-name">{entry.model}</span>
                    <span className="table-secondary">
                      in {compact(entry.input_tokens)} · cache {compact(entry.cached_tokens)} · out {compact(entry.output_tokens)}
                      {entry.plan_type ? ` · ${entry.plan_type}` : ""}
                    </span>
                  </td>
                  <td><ProviderLabel source={entry.source} /></td>
                  <td className="numeric">{compact(entry.tokens_5h)}</td>
                  <td className="numeric">{compact(entry.tokens_7d)}</td>
                  <td className="numeric">{compact(entry.total_tokens)}</td>
                  <td>{formatLimit(entry.primary_limit)}</td>
                  <td>{formatLimit(entry.secondary_limit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="No model usage recorded yet">Run synapse-cli sync to import local token usage and rate limits.</Empty>
      )}
    </section>
  );
}

function Breakdown({ sessions }: { sessions: SessionSummary[] }) {
  return <section className="dash-panel agent-panel">
    <PanelTitle title="Agent breakdown" description="Share of recorded sessions" />
    <div className="agent-total"><strong>{sessions.length}</strong><span>Total sessions</span></div>
    <div className="agent-distribution" aria-hidden="true">
      {sources.map((source) => <span key={source} style={{ flex: sessions.filter((session) => session.source === source).length, background: colors[source] }} />)}
    </div>
    <div className="agent-list">
      {sources.map((source) => {
        const count = sessions.filter((session) => session.source === source).length;
        return <div className="agent-row" key={source}><ProviderLabel source={source} /><strong>{count}</strong><span>{sessions.length ? Math.round(count / sessions.length * 100) : 0}%</span></div>;
      })}
    </div>
    <div className="agent-panel-footer"><ViewLink href="/integrations">Manage integrations</ViewLink></div>
  </section>;
}

function ActivityChart({ entries, days }: { entries: SessionSummary[]; days: number }) {
  return <section className="dash-panel activity-panel">
    <PanelTitle title="Session activity" description="Imported sessions by agent over time">
      <div className="chart-legend" aria-label="Chart series">
        {sources.map((source) => <span key={source}><i style={{ background: colors[source] }} />{sourceLabel(source)}</span>)}
      </div>
    </PanelTitle>
    <div className="activity-chart">
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <BarChart data={activityFor(entries, days)} margin={{ left: -20, right: 8, top: 8, bottom: 0 }} barGap={4} barCategoryGap={days === 7 ? "30%" : "16%"}>
          <CartesianGrid vertical={false} stroke="#e9ecf3" strokeDasharray="3 4" />
          <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fill: "#616b82", fontSize: 11 }} tickMargin={10} interval={days === 7 ? "preserveStartEnd" : 5} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: "#616b82", fontSize: 11 }} />
          <Tooltip cursor={{ fill: "#f1f4fc" }} contentStyle={{ border: "1px solid #e2e6ef", borderRadius: 9, fontSize: 12 }} />
          {sources.map((source) => <Bar key={source} dataKey={sourceLabel(source)} fill={colors[source]} radius={[4, 4, 0, 0]} maxBarSize={23} isAnimationActive={false} />)}
        </BarChart>
      </ResponsiveContainer>
    </div>
  </section>;
}

export function DashboardActivity({ analytics = false }: { analytics?: boolean }) {
  const [days, setDays] = useState(7);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [decisions, setDecisions] = useState<SavedDecision[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [models, setModels] = useState<ModelUsage[]>([]);
  const [stats, setStats] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [needsConnection, setNeedsConnection] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      Promise.all([
        apiFetch<Analytics>("/analytics", { signal: controller.signal }),
        apiFetch<SessionSummary[]>("/sessions?limit=100", { signal: controller.signal }),
        apiFetch<SavedDecision[]>("/decisions?limit=20", { signal: controller.signal }),
        apiFetch<Project[]>("/projects", { signal: controller.signal }),
        apiFetch<UsageReport>("/usage", { signal: controller.signal }).catch(() => ({ models: [] })),
      ]);

    const syncFirst = analytics
      ? Promise.resolve()
      : (async () => {
          await apiFetch("/sync", { method: "POST", signal: controller.signal });
          const deadline = Date.now() + 20000;
          while (Date.now() < deadline && !controller.signal.aborted) {
            const { running } = await apiFetch<{ running: boolean }>("/sync", { signal: controller.signal });
            if (!running) return;
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
        })().catch(() => undefined);

    syncFirst
      .then(load)
      .then(([analyticsData, sessionData, decisionData, projectData, usageData]) => {
        if (controller.signal.aborted) return;
        setStats(analyticsData);
        setSessions(sessionData);
        setDecisions(decisionData);
        setProjects(projectData);
        setModels(usageData.models);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) {
          setError(err.message);
          setNeedsConnection(usesLocalConnector() && err instanceof ApiError && err.status === 401);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [analytics]);

  const analyzed = stats?.analyzed_sessions ?? 0;
  const totalSessions = stats?.sessions ?? 0;
  const metrics = [
    { label: "Recorded sessions", value: String(totalSessions), note: `${stats?.projects ?? 0} projects`, icon: Activity, tone: "blue" },
    { label: "Decisions captured", value: String(stats?.decisions ?? 0), note: `${analyzed} analyzed sessions`, icon: BookOpen, tone: "violet" },
    { label: "Agent sources", value: String(sources.filter((source) => (stats?.[`${source}_sessions`] ?? 0) > 0).length), note: "Providers with recorded sessions", icon: Layers3, tone: "orange" },
    { label: "Analysis rate", value: `${totalSessions ? Math.round(analyzed / totalSessions * 100) : 0}%`, note: `${analyzed} completed`, icon: CheckCircle2, tone: "green" },
  ];

  return <>
    <PageTitle title={analytics ? "Analytics" : "Overview"} description={analytics ? "Track agent usage, throughput, and extraction coverage." : "Monitor agent sessions and the engineering knowledge they leave behind."}>
      <label className="date-filter"><CalendarDays size={16} aria-hidden="true" /><span className="sr-only">Date range</span><select value={days} onChange={(event) => setDays(Number(event.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select></label>
      {!analytics && <ImportLink />}
    </PageTitle>
    {!analytics && <LocalConnection showWhenConnected={false} needsConnection={needsConnection} />}
    {error && (analytics || !needsConnection) && <section className="dash-panel"><Empty title="Could not load workspace data">{error} {needsConnection
      ? <a href={connectorApprovalUrl}>Connect this computer</a>
      : <Link href="/integrations">Open Integrations</Link>}</Empty></section>}
    {!error && loading && <section className="dash-panel"><Empty title="Loading workspace…">Fetching data from Synapse API.</Empty></section>}
    {!error && !loading && <>
      <dl className="metric-grid">
        {metrics.map(({ label, value, note, icon: Icon, tone }) => <div className="metric" key={label}>
          <dt><span className="metric-icon" data-tone={tone}><Icon size={16} aria-hidden="true" /></span>{label}</dt>
          <dd>{value}</dd><dd className="metric-note">{note}</dd>
        </div>)}
      </dl>
      <div className="overview-grid">
        <ActivityChart entries={sessions} days={days} />
        <Breakdown sessions={sessions} />
      </div>
      <ModelUsagePanel models={models} />
      {analytics ? <section className="dash-panel analytics-projects">
        <PanelTitle title="Usage by project" description="Recorded sessions and extracted decisions per project" />
        {projects.length ? <div className="table-scroll" role="region" aria-label="Project usage">
          <table className="session-table"><thead><tr><th scope="col">Project</th><th scope="col">Sessions</th><th scope="col">Decisions</th></tr></thead><tbody>
            {projects.map((project) => (
              <tr key={project.name}>
                <td><Link href={`/sessions?project=${encodeURIComponent(project.name)}`} className="session-name">{project.name}</Link></td>
                <td>{project.sessions}</td>
                <td>{project.decisions}</td>
              </tr>
            ))}
          </tbody></table>
        </div> : <Empty title="No projects yet">Projects appear once sessions are imported into the database.</Empty>}
      </section> : <div className="overview-grid recent-grid">
        <section className="dash-panel">
          <PanelTitle title="Recent sessions" description="Latest activity across your workspace"><ViewLink href="/sessions">View all</ViewLink></PanelTitle>
          <SessionTable entries={sessions.slice(0, 5)} />
        </section>
        <section className="dash-panel">
          <PanelTitle title="Recent decisions" description="Knowledge extracted from sessions" />
          {decisions.length ? <ul className="decision-preview">{decisions.slice(0, 3).map((decision, index) => <li key={decisionAnchor(decision, index)}><Link href={`/knowledge#${decisionAnchor(decision, index)}`}>
            <span className="decision-icon"><BookOpen size={15} aria-hidden="true" /></span>
            <span><strong>{decision.title}</strong><small>{decision.project}</small></span>
          </Link></li>)}</ul> : <Empty title="No decisions yet">Run extraction on an imported session to capture decisions.</Empty>}
          <div className="agent-panel-footer"><ViewLink href="/knowledge">View knowledge</ViewLink></div>
        </section>
      </div>}
    </>}
  </>;
}
