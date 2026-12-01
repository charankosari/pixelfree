import { useEffect, useState } from 'react';
import {
  fmtDuration,
  fmtNum,
  fmtTime,
  type Api,
  type FunnelResult,
  type FunnelStep,
  type Overview as OverviewData,
  type ScreenStats,
  type SessionEvent,
  type SessionSummary,
} from '../api';
import { BarChart } from './BarChart';
import { countryName, flag } from '../geo';
import { Replay } from './Replay';

/** Small async helper: re-runs when deps change, exposes data/error/loading. */
function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, set] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  useEffect(() => {
    let alive = true;
    set((s) => ({ ...s, loading: true, error: undefined }));
    fn().then(
      (data) => alive && set({ data, loading: false }),
      (e: unknown) => alive && set({ error: e instanceof Error ? e.message : String(e), loading: false }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

const Err = ({ msg }: { msg?: string }) => (msg ? <div className="error">{msg}</div> : null);

export function OverviewView({ api, project, days, country }: { api: Api; project: string; days: number; country?: string }) {
  const { data, error, loading } = useLoad<OverviewData>(() => api.overview(project, days, country), [project, days, country]);
  if (error) return <Err msg={error} />;
  if (!data) return <p className="muted">{loading ? 'Loading…' : ''}</p>;
  const { totals, series } = data;
  return (
    <>
      <div className="tiles">
        <Tile label="Sessions" value={fmtNum(totals.sessions)} />
        <Tile label="Users (anonymous)" value={fmtNum(totals.users)} />
        <Tile label="Events" value={fmtNum(totals.events)} />
        <Tile label="Events / session" value={totals.sessions ? (totals.events / totals.sessions).toFixed(1) : '—'} />
      </div>
      <div className="card">
        <h2>Sessions per day</h2>
        {series.length === 0 ? (
          <p className="muted">No data yet. Send events with your project key to see them here.</p>
        ) : (
          <BarChart
            bars={series.map((d) => ({
              label: d.day.slice(5),
              value: d.sessions,
              tip: `${d.day}: ${fmtNum(d.sessions)} sessions · ${fmtNum(d.users)} users · ${fmtNum(d.events)} events`,
            }))}
          />
        )}
      </div>
      {series.length > 0 && (
        <div className="card">
          <h2>Daily table</h2>
          <table>
            <thead>
              <tr><th>Day</th><th className="num">Sessions</th><th className="num">Users</th><th className="num">Events</th></tr>
            </thead>
            <tbody>
              {series.map((d) => (
                <tr key={d.day}><td>{d.day}</td><td className="num">{fmtNum(d.sessions)}</td><td className="num">{fmtNum(d.users)}</td><td className="num">{fmtNum(d.events)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const Tile = ({ label, value }: { label: string; value: string }) => (
  <div className="tile">
    <div className="label">{label}</div>
    <div className="value">{value}</div>
  </div>
);

export function SessionsView({
  api,
  project,
  openId,
  onOpen,
  country,
}: {
  api: Api;
  project: string;
  openId: string | null;
  onOpen: (id: string | null) => void;
  country?: string;
}) {
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useLoad(() => api.sessions(project, 100, undefined, country), [project, reload, country]);
  if (openId) {
    const summary = data?.sessions.find((s) => s.session_id === openId);
    return <SessionDetail api={api} project={project} sessionId={openId} summary={summary} onBack={() => onOpen(null)} />;
  }
  return (
    <div className="card">
      <div className="toolbar" style={{ marginBottom: 8 }}>
        <h2 style={{ margin: '0 auto 0 0' }}>Recent sessions</h2>
        <button onClick={() => setReload((r) => r + 1)}>Refresh</button>
      </div>
      <Err msg={error} />
      {loading && !data && <p className="muted">Loading…</p>}
      {data && data.sessions.length === 0 && <p className="muted">No sessions yet.</p>}
      {data && data.sessions.length > 0 && (
        <table>
          <thead>
            <tr><th>Started</th><th>Location</th><th>Platform</th><th>App</th><th className="num">Duration</th><th className="num">Screens</th><th className="num">Events</th><th>User</th></tr>
          </thead>
          <tbody>
            {data.sessions.map((s) => (
              <tr key={s.session_id} className="clickable" onClick={() => onOpen(s.session_id)}>
                <td>{fmtTime(s.start_ts)}</td>
                <td title={s.country ? countryName(s.country) : 'Unknown'}>
                  {s.country ? `${flag(s.country)} ${s.region ? s.region : s.country}` : <span className="muted">—</span>}
                </td>
                <td>{s.platform} · {s.ui_toolkit.replace('_', ' ')}</td>
                <td>{s.app_version}</td>
                <td className="num">{fmtDuration(s.duration_ms)}</td>
                <td className="num">{s.screen_count}</td>
                <td className="num">{s.event_count}</td>
                <td className="muted">{s.anon_id.slice(0, 8)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function SessionDetail({
  api,
  project,
  sessionId,
  summary,
  onBack,
}: {
  api: Api;
  project: string;
  sessionId: string;
  summary?: SessionSummary;
  onBack: () => void;
}) {
  const { data, error } = useLoad<{ events: SessionEvent[] }>(() => api.sessionEvents(project, sessionId), [project, sessionId]);
  return (
    <>
      <div className="toolbar">
        <button onClick={onBack}>← Sessions</button>
        <span className="muted">
          {summary
            ? `${fmtTime(summary.start_ts)} · ${summary.platform} · app ${summary.app_version} · user ${summary.anon_id.slice(0, 8)}`
            : `session ${sessionId.slice(0, 8)}`}
        </span>
      </div>
      <Err msg={error} />
      {data ? <Replay events={data.events} /> : !error && <p className="muted">Loading…</p>}
    </>
  );
}

export function ScreensView({ api, project, days }: { api: Api; project: string; days: number }) {
  const { data, error, loading } = useLoad<{ screens: ScreenStats[] }>(() => api.screens(project, days), [project, days]);
  if (error) return <Err msg={error} />;
  if (!data) return <p className="muted">{loading ? 'Loading…' : ''}</p>;
  const rows = [...data.screens].sort((a, b) => b.views - a.views);
  const max = Math.max(1, ...rows.map((r) => r.views));
  return (
    <div className="card">
      <h2>Screens · last {days} days</h2>
      {rows.length === 0 ? (
        <p className="muted">No screen views yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Screen</th><th className="num">Views</th><th style={{ width: '30%' }} /><th className="num">Sessions</th><th className="num">Avg time</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.screen_id}>
                <td>{r.screen_id}</td>
                <td className="num">{fmtNum(r.views)}</td>
                <td>
                  <div style={{ height: 8, width: `${(r.views / max) * 100}%`, background: 'var(--mark)', borderRadius: '0 4px 4px 0' }} />
                </td>
                <td className="num">{fmtNum(r.unique_sessions)}</td>
                <td className="num">{fmtDuration(r.avg_time_on_screen_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const STEP_TYPES = ['screen_view', 'custom', 'tap'] as const;

export function FunnelView({ api, project, days, country }: { api: Api; project: string; days: number; country?: string }) {
  const [steps, setSteps] = useState<FunnelStep[]>([
    { type: 'screen_view', screen_id: 'home' },
    { type: 'screen_view', screen_id: 'product' },
    { type: 'custom', name: 'add_to_cart' },
    { type: 'screen_view', screen_id: 'checkout' },
  ]);
  const [windowMin, setWindowMin] = useState(30);
  const [result, setResult] = useState<FunnelResult | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setResult(await api.funnel(project, steps, windowMin * 60000, days, country));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const update = (i: number, s: FunnelStep) => setSteps((all) => all.map((x, j) => (j === i ? s : x)));
  const key = (s: FunnelStep): 'screen_id' | 'name' | 'target_id' =>
    s.type === 'custom' ? 'name' : s.type === 'tap' ? 'target_id' : 'screen_id';
  const first = result?.steps[0]?.sessions ?? 0;

  return (
    <>
      <div className="card">
        <h2>Funnel steps (sessions, in order)</h2>
        {steps.map((s, i) => (
          <div className="funnel-step" key={i}>
            <span className="muted" style={{ width: 20 }}>{i + 1}.</span>
            <select value={s.type} onChange={(e) => update(i, { type: e.target.value })}>
              {STEP_TYPES.map((t) => <option key={t}>{t}</option>)}
            </select>
            <input
              placeholder={key(s)}
              value={(s[key(s)] as string | undefined) ?? ''}
              onChange={(e) => update(i, { type: s.type, [key(s)]: e.target.value || undefined })}
            />
            <button onClick={() => setSteps((all) => all.filter((_, j) => j !== i))} disabled={steps.length <= 2} aria-label="remove step">✕</button>
          </div>
        ))}
        <div className="controls">
          <button onClick={() => setSteps((all) => [...all, { type: 'screen_view' }])} disabled={steps.length >= 10}>+ Step</button>
          <label className="muted">
            Window&nbsp;
            <input type="number" min={1} value={windowMin} onChange={(e) => setWindowMin(Math.max(1, Number(e.target.value)))} style={{ width: 70 }} /> min
          </label>
          <button className="primary" onClick={run} disabled={busy}>{busy ? 'Running…' : 'Run funnel'}</button>
        </div>
      </div>
      <Err msg={error} />
      {result && (
        <div className="card">
          <h2>Conversion · last {days} days</h2>
          <table>
            <thead>
              <tr><th>Step</th><th className="num">Sessions</th><th style={{ width: '40%' }} /><th className="num">Of first</th><th className="num">From previous</th></tr>
            </thead>
            <tbody>
              {result.steps.map((r, i) => {
                const prev = i === 0 ? r.sessions : result.steps[i - 1]!.sessions;
                const pct = first ? (r.sessions / first) * 100 : 0;
                return (
                  <tr key={i}>
                    <td>{i + 1}. {r.step.type} · {r.step.screen_id ?? r.step.name ?? r.step.target_id ?? 'any'}</td>
                    <td className="num">{fmtNum(r.sessions)}</td>
                    <td><div title={`${pct.toFixed(1)}%`} style={{ height: 14, width: `${pct}%`, minWidth: r.sessions ? 2 : 0, background: 'var(--mark)', borderRadius: '0 4px 4px 0' }} /></td>
                    <td className="num">{first ? `${pct.toFixed(1)}%` : '—'}</td>
                    <td className="num">{i === 0 ? '—' : prev ? `${((r.sessions / prev) * 100).toFixed(1)}%` : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
