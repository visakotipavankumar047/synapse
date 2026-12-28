"use client";

import { Activity, BarChart3, BookOpen, Boxes, FolderGit2, LayoutGrid, Plug, Search, Workflow } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { apiFetch, compact, type ModelUsage, type RateLimitWindow, type UsageReport } from "@/lib/api";

const navigation = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/sessions", label: "Sessions", icon: Activity },
  { href: "/projects", label: "Projects", icon: FolderGit2 },
  { href: "/knowledge", label: "Knowledge", icon: BookOpen },
  { href: "/search", label: "Search", icon: Search },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/integrations", label: "Integrations", icon: Plug },
] as const;

function summarizeSource(models: ModelUsage[], match: (entry: ModelUsage) => boolean) {
  const rows = models.filter(match);
  const tokens5h = rows.reduce((sum, r) => sum + r.tokens_5h, 0);
  const tokens7d = rows.reduce((sum, r) => sum + r.tokens_7d, 0);
  const primary = rows.find((r) => r.primary_limit)?.primary_limit ?? null;
  const secondary = rows.find((r) => r.secondary_limit)?.secondary_limit ?? null;
  return { count: rows.length, tokens5h, tokens7d, primary, secondary };
}

function LimitBar({ label, window }: { label: string; window: RateLimitWindow | null }) {
  if (!window) {
    return <div className="sidebar-limit"><span>{label}</span><small>N/A</small></div>;
  }
  const used = Math.round(window.used_percent);
  const left = Math.round(window.remaining_percent);
  return (
    <div className="sidebar-limit">
      <div><span>{label}</span><small>{left}% left ({used}% used)</small></div>
      <div className="sidebar-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, used))}%` }} /></div>
    </div>
  );
}

function SidebarUsage() {
  const [models, setModels] = useState<ModelUsage[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<UsageReport>("/usage", { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setModels(data.models);
      })
      .catch(() => {
        if (!controller.signal.aborted) setModels([]);
      });
    return () => controller.abort();
  }, []);

  if (!models || !models.length) {
    return (
      <Link href="/analytics" className="sidebar-usage">
        <strong>Model usage</strong>
        <small>{models === null ? "Loading…" : "Run sync to populate"}</small>
      </Link>
    );
  }

  const groups = [
    { label: "Codex", color: "#355ce8", ...summarizeSource(models, (m) => m.source === "codex") },
    { label: "Gemini", color: "#9270d9", ...summarizeSource(models, (m) => m.source === "gemini") },
    { label: "Antigravity", color: "#128579", ...summarizeSource(models, (m) => m.source === "antigravity") },
  ].filter((g) => g.count > 0);

  return (
    <Link href="/analytics" className="sidebar-usage" aria-label="View model usage and limits">
      <div className="sidebar-usage-head"><strong>Model usage</strong><small>5h · 7d</small></div>
      {groups.map((group) => (
        <div className="sidebar-usage-group" key={group.label}>
          <div className="sidebar-usage-title">
            <span><i style={{ background: group.color }} />{group.label}</span>
            <small>{compact(group.tokens5h)} / {compact(group.tokens7d)}</small>
          </div>
          <LimitBar label="5h" window={group.primary} />
          <LimitBar label="Weekly" window={group.secondary} />
        </div>
      ))}
    </Link>
  );
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const active = navigation.find(({ href }) => href === "/" ? pathname === "/" || pathname === "/overview" : pathname.startsWith(href));
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (pathname === "/search") {
          document.getElementById("workspace-search")?.focus();
        } else {
          router.push("/search");
        }
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [pathname, router]);

  return (
    <div className="dashboard-shell">
      <a className="skip-link" href="#dashboard-content">Skip to content</a>
      <aside className="workspace-sidebar">
        <Link className="wordmark" href="/">
          <span className="brand-mark"><Workflow size={20} strokeWidth={2.2} /></span>
          <span>Synapse</span>
        </Link>
        <div className="workspace-picker">
          <span className="workspace-icon"><Boxes size={16} /></span>
          <span><strong>Local workspace</strong><small>Personal</small></span>
        </div>
        <nav className="workspace-nav" aria-label="Workspace">
          {navigation.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} aria-current={active?.href === href ? "page" : undefined}>
              <Icon size={17} aria-hidden="true" />
              <span>{label}</span>
            </Link>
          ))}
        </nav>
        <SidebarUsage />
        <div className="sidebar-footer">
          <span className="workspace-avatar" aria-hidden="true">S</span>
          <span><strong>Synapse workspace</strong><small>SQLite</small></span>
        </div>
      </aside>
      <div className="workspace-body">
        <header className="workspace-header">
          <div className="breadcrumbs"><span>Workspace</span><span aria-hidden="true">/</span><strong>{active?.label ?? "Synapse"}</strong></div>
          <div className="workspace-header-actions">
            <Link href="/search" className="global-search" aria-label="Search workspace">
              <Search size={16} aria-hidden="true" /><span>Search workspace</span><kbd>⌘ K</kbd>
            </Link>
          </div>
        </header>
        <main className="workspace-main" id="dashboard-content">{children}</main>
      </div>
    </div>
  );
}
