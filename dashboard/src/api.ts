/** Typed client for the /v1/admin query API (services/ingestion/src/admin.rs). */

export interface Project {
  id: string;
  name: string;
  public_key: string;
  created_at: string;
}
export interface DayStats {
  day: string;
  sessions: number;
  users: number;
  events: number;
}
export interface Overview {
  days: number;
  series: DayStats[];
  totals: { sessions: number; users: number; events: number };
}
export interface SessionSummary {
  session_id: string;
  anon_id: string;
  start_ts: number;
  end_ts: number;
  duration_ms: number;
  event_count: number;
  screen_count: number;
  platform: string;
  ui_toolkit: string;
  app_version: string;
}
export interface SessionEvent {
  id: string;
  seq: number;
  type: string;
  purpose: string;
  client_ts: number;
  server_ts: number;
  screen_id?: string | null;
  prev_screen_id?: string | null;
  layout_id?: string | null;
  sensitive?: boolean | null;
  target_id?: string | null;
  x?: number | null;
  y?: number | null;
  max_offset_y?: number | null;
  duration_ms?: number | null;
  foreground_ms?: number | null;
  name?: string | null;
  props?: Record<string, unknown> | null;
  error_type?: string | null;
  handled?: boolean | null;
  /** layout_keyframe only */
  viewport?: { w: number; h: number } | null;
  nodes?: LayoutNode[] | null;
}

export type LayoutKind = 'button' | 'text' | 'image' | 'input' | 'list' | 'card' | 'container' | 'other';
export interface LayoutNode {
  id: string;
  kind: LayoutKind;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface ScreenStats {
  screen_id: string;
  views: number;
  unique_sessions: number;
  avg_time_on_screen_ms?: number | null;
}
export interface Heatmap {
  screen_id: string;
  days: number;
  grid: { cols: number; rows: number };
  total_taps: number;
  sessions: number;
  min_sessions: number;
  suppressed: boolean;
  cells: { c: number; r: number; n: number }[];
  targets: { target_id: string; taps: number; sessions: number }[];
  keyframe: { viewport: { w: number; h: number }; nodes: LayoutNode[] } | null;
}
export interface RageTap {
  screen_id: string;
  target_id: string;
  occurrences: number;
  sessions: number;
  example_sessions: string[];
}
export interface DeadTap {
  screen_id: string;
  target_id: string;
  taps: number;
  dead: number;
  dead_ratio: number;
  sessions: number;
  example_sessions: string[];
}
export interface Issues {
  days: number;
  rage_taps: RageTap[];
  dead_taps: DeadTap[];
}
export interface Performance {
  days: number;
  requests: { method: string; host: string; route: string; count: number; error_rate: number; p50_ms: number; p95_ms: number }[];
  startup: { count: number; p50_ms: number | null; p95_ms: number | null };
  frames: { screen_id: string; visits: number; frames: number; slow_ratio: number; frozen_frames: number }[];
  errors: { error_type: string; count: number; sessions: number; handled_ratio: number }[];
}
export interface FunnelStep {
  type: string;
  screen_id?: string;
  name?: string;
  target_id?: string;
}
export interface FunnelResult {
  steps: { index: number; step: FunnelStep; sessions: number }[];
}

export interface Connection {
  baseUrl: string;
  token: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function createApi(conn: Connection) {
  const base = conn.baseUrl.replace(/\/+$/, '') + '/v1/admin';
  async function req<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(base + path, {
      ...init,
      headers: { Authorization: `Bearer ${conn.token}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
    if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => '')) || res.statusText);
    return (await res.json()) as T;
  }
  const p = (id: string) => `/projects/${encodeURIComponent(id)}`;
  return {
    projects: () => req<Project[] | { projects: Project[] }>('/projects').then((r) => (Array.isArray(r) ? r : r.projects)),
    createProject: (name: string) => req<Project>('/projects', { method: 'POST', body: JSON.stringify({ name }) }),
    overview: (id: string, days: number) => req<Overview>(`${p(id)}/overview?days=${days}`),
    sessions: (id: string, limit = 50, before?: number) =>
      req<{ sessions: SessionSummary[]; next_before?: number | null }>(
        `${p(id)}/sessions?limit=${limit}${before ? `&before=${before}` : ''}`,
      ),
    sessionEvents: (id: string, sessionId: string) =>
      req<{ events: SessionEvent[] }>(`${p(id)}/sessions/${encodeURIComponent(sessionId)}/events`),
    screens: (id: string, days: number) => req<{ screens: ScreenStats[] }>(`${p(id)}/screens?days=${days}`),
    heatmap: (id: string, screenId: string, days: number) =>
      req<Heatmap>(`${p(id)}/heatmap?screen_id=${encodeURIComponent(screenId)}&days=${days}`),
    issues: (id: string, days: number) => req<Issues>(`${p(id)}/issues?days=${days}`),
    performance: (id: string, days: number) => req<Performance>(`${p(id)}/performance?days=${days}`),
    funnel: (id: string, steps: FunnelStep[], windowMs: number, days: number) =>
      req<FunnelResult>(`${p(id)}/funnel`, {
        method: 'POST',
        body: JSON.stringify({ steps, window_ms: windowMs, days }),
      }),
  };
}

export type Api = ReturnType<typeof createApi>;

export const fmtDuration = (ms: number | null | undefined): string => {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
export const fmtNum = (n: number) => new Intl.NumberFormat().format(n);
export const fmtTime = (ms: number) => new Date(ms).toLocaleString();
