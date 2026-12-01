import { useEffect, useState } from 'react';
import { fmtDuration, fmtNum, type Api, type Performance } from '../api';

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** Network latency, startup, frame health and error types (diagnostics consent only). */
export function PerformanceView({ api, project, days }: { api: Api; project: string; days: number }) {
  const [state, set] = useState<{ data?: Performance; error?: string }>({});
  useEffect(() => {
    let alive = true;
    set({});
    api.performance(project, days).then(
      (data) => alive && set({ data }),
      (e: Error) => alive && set({ error: e.message }),
    );
    return () => {
      alive = false;
    };
  }, [api, project, days]);
  if (state.error) return <div className="error">{state.error}</div>;
  const d = state.data;
  if (!d) return <p className="muted">Loading…</p>;
  const maxP95 = Math.max(1, ...d.requests.map((r) => r.p95_ms));
  return (
    <>
      <div className="tiles">
        <div className="tile"><div className="label">Startup p50</div><div className="value">{fmtDuration(d.startup.p50_ms)}</div></div>
        <div className="tile"><div className="label">Startup p95</div><div className="value">{fmtDuration(d.startup.p95_ms)}</div></div>
        <div className="tile"><div className="label">Requests</div><div className="value">{fmtNum(d.requests.reduce((n, r) => n + r.count, 0))}</div></div>
        <div className="tile"><div className="label">Errors</div><div className="value">{fmtNum(d.errors.reduce((n, e) => n + e.count, 0))}</div></div>
      </div>
      <div className="card">
        <h2>Network · slowest routes (p95)</h2>
        {d.requests.length === 0 ? (
          <p className="muted">No request summaries. Enable them per host with <code>networkHosts</code> in the SDK config.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Route</th><th className="num">Requests</th><th className="num">p50</th><th className="num">p95</th><th style={{ width: '22%' }} /><th className="num">Errors</th></tr>
            </thead>
            <tbody>
              {d.requests.map((r) => (
                <tr key={`${r.method} ${r.host}${r.route}`}>
                  <td><span className="badge">{r.method}</span> <span className="muted">{r.host}</span>{r.route}</td>
                  <td className="num">{fmtNum(r.count)}</td>
                  <td className="num">{fmtDuration(r.p50_ms)}</td>
                  <td className="num">{fmtDuration(r.p95_ms)}</td>
                  <td><div style={{ height: 8, width: `${(r.p95_ms / maxP95) * 100}%`, background: 'var(--mark)', borderRadius: '0 4px 4px 0' }} /></td>
                  <td className="num">{r.error_rate > 0 ? <span className="badge crit">{pct(r.error_rate)}</span> : '0%'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="note">Routes are templates (e.g. <code>/orders/:id</code>); URLs, query strings, headers and bodies are never collected. Errors = network failures and 5xx.</p>
      </div>
      <div className="card">
        <h2>Frames · janky screens</h2>
        {d.frames.length === 0 ? (
          <p className="muted">No frame data (Flutter SDK reports it; React Native needs a native module).</p>
        ) : (
          <table>
            <thead><tr><th>Screen</th><th className="num">Visits</th><th className="num">Frames</th><th className="num">Slow (&gt;16 ms)</th><th className="num">Frozen (&gt;700 ms)</th></tr></thead>
            <tbody>
              {d.frames.map((f) => (
                <tr key={f.screen_id}>
                  <td>{f.screen_id}</td>
                  <td className="num">{fmtNum(f.visits)}</td>
                  <td className="num">{fmtNum(f.frames)}</td>
                  <td className="num">{pct(f.slow_ratio)}</td>
                  <td className="num">{f.frozen_frames > 0 ? <span className="badge crit">{fmtNum(f.frozen_frames)}</span> : 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2>Errors by type</h2>
        {d.errors.length === 0 ? (
          <p className="muted">No errors reported.</p>
        ) : (
          <table>
            <thead><tr><th>Error type</th><th className="num">Count</th><th className="num">Sessions</th><th className="num">Handled</th></tr></thead>
            <tbody>
              {d.errors.map((e) => (
                <tr key={e.error_type}>
                  <td>{e.error_type}</td>
                  <td className="num">{fmtNum(e.count)}</td>
                  <td className="num">{fmtNum(e.sessions)}</td>
                  <td className="num">{pct(e.handled_ratio)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="note">Only the error type is collected — never messages or stack traces.</p>
      </div>
    </>
  );
}
