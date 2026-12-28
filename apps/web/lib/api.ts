import { connectorFetch, pairingCode, usesLocalConnector } from "./companion";

export type Source = "codex" | "gemini" | "antigravity";
export type Role = "user" | "assistant" | "tool" | "system" | "developer";
export type SearchMode = "keyword" | "semantic" | "hybrid";

export const sources: Source[] = ["codex", "gemini", "antigravity"];

const sourceNames = { codex: "Codex", gemini: "Gemini CLI", antigravity: "Antigravity" };

export function sourceLabel(source: Source): string {
  return sourceNames[source];
}

export type Message = {
  id: string;
  role: Role;
  content: string;
};

export type NewSession = {
  source: Source;
  external_id: string;
  project: string;
  title: string;
  messages: Message[];
};

export type SessionSummary = {
  id: string;
  source: Source;
  external_id: string;
  project: string;
  title: string;
  imported_at: string;
  analyzed: boolean;
};

export type Decision = {
  title: string;
  rationale: string;
  alternatives: string[];
  evidence_message_ids: string[];
};

export type Extraction = {
  session_id: string;
  model: string;
  summary: string;
  decisions: Decision[];
};

export type Session = SessionSummary & {
  messages: Message[];
  extraction: Extraction | null;
};

export type SavedDecision = Decision & {
  session_id: string;
  project: string;
};

export type Project = {
  name: string;
  sessions: number;
  decisions: number;
};

export type Analytics = {
  projects: number;
  sessions: number;
  analyzed_sessions: number;
  decisions: number;
  codex_sessions: number;
  gemini_sessions: number;
  antigravity_sessions: number;
};

export type RateLimitWindow = {
  window_minutes: number;
  used_percent: number;
  remaining_percent: number;
  resets_at: number | null;
};

export type ModelUsage = {
  source: Source;
  model: string;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  total_tokens: number;
  tokens_5h: number;
  tokens_7d: number;
  primary_limit: RateLimitWindow | null;
  secondary_limit: RateLimitWindow | null;
  plan_type: string | null;
  updated_at: string | null;
};

export type UsageReport = {
  models: ModelUsage[];
};

export type SearchHit = {
  id: string;
  title: string;
  score: number;
  snippet?: string;
};

export type SearchResponse = {
  mode: SearchMode;
  embedding_model: string | null;
  hits: SearchHit[];
  sessions_considered: number;
  more_sessions: boolean;
};

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const options = {
    ...init,
    cache: "no-store" as const,
    headers: init?.body
      ? { "content-type": "application/json", ...init.headers }
      : init?.headers,
  };
  const code = usesLocalConnector() ? pairingCode() : null;
  if (usesLocalConnector() && !code) {
    throw new ApiError("Connect this computer from Integrations to see its local data.", 401);
  }
  const response = code
    ? await connectorFetch(path, code, options)
    : await fetch(`/api${path}`, options);
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = await response.json();
      if (typeof body?.detail === "string") message = body.detail;
      else if (typeof body?.message === "string") message = body.message;
      else if (typeof body?.error === "string") message = body.error;
    } catch {
      // Keep status message.
    }
    throw new ApiError(message, response.status);
  }
  return response.json() as Promise<T>;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date);
}

export function compact(value: number): string {
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

export function decisionAnchor(decision: SavedDecision, index: number): string {
  return `${decision.session_id}-${index}`;
}

export function activityFor(sessions: SessionSummary[], days: number) {
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: days }, (_, index) => {
    const dayStart = todayUtc - (days - 1 - index) * 86_400_000;
    const key = new Date(dayStart).toISOString().slice(0, 10);
    const label = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(dayStart));
    const entries = sessions.filter((session) => session.imported_at.slice(0, 10) === key);
    return {
      date: label,
      Codex: entries.filter((session) => session.source === "codex").length,
      "Gemini CLI": entries.filter((session) => session.source === "gemini").length,
      Antigravity: entries.filter((session) => session.source === "antigravity").length,
    };
  });
}
