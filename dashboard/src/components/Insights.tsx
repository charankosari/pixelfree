import { useEffect, useState } from 'react';
import { fmtNum, lastDays, type Api, type Heatmap, type Issues, type ScreenStats } from '../api';
import { WireNode } from './Replay';

function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [s, set] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  useEffect(() => {
    let alive = true;
    set((p) => ({ ...p, loading: true, error: undefined }));
    fn().then(
      (data) => alive && set({ data, loading: false }),
      (e: unknown) => alive && set({ error: e instanceof Error ? e.message : String(e), loading: false }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return s;
}

const PHONE_W = 280;

/** Tap density on a screen, drawn over its latest captured wireframe. Aggregates only. */
export function HeatmapView({ api, project, days }: { api: Api; project: string; days: number }) {
  const screens = useAsync<{ screens: ScreenStats[] }>(() => api.screens(project, days), [project, days]);
  const [screen, setScreen] = useState<string>('');
  useEffect(() => {
    const list = screens.data?.screens ?? [];
    if (list.length && !list.some((s) => s.screen_id === screen)) {
      setScreen([...list].sort((a, b) => b.views - a.views)[0]!.screen_id);
    }
  }, [screens.data, screen]);
  const hm = useAsync<Heatmap | null>(() => (screen ? api.heatmap(project, screen, days) : Promise.resolve(null)), [project, screen, days]);

  if (screens.error) return <div className="error">{screens.error}</div>;
  const list = [...(screens.data?.screens ?? [])].sort((a, b) => b.views - a.views);
  const h = hm.data;
  return (
    <>
      <div className="toolbar">
        <label className="muted">
          Screen&nbsp;
          <select value={screen} onChange={(e) => setScreen(e.target.value)} aria-label="screen">
            {list.map((s) => (
              <option key={s.screen_id} value={s.screen_id}>{s.screen_id}</option>
            ))}
          </select>
        </label>
        {h && !h.suppressed && (
          <span className="muted">{fmtNum(h.total_taps)} taps · {fmtNum(h.sessions)} sessions</span>
        )}
      </div>
      {hm.error && <div className="error">{hm.error}</div>}
      {!h && hm.loading && <p className="muted">Loading…</p>}
      {h && (
        <div className="replay">
          <div>
            <HeatPhone h={h} />
            <div className="heat-legend" aria-hidden="true">
              <span>fewer taps</span>
              <i />
              <span>more</span>
            </div>
            <p className="note">
              Aggregated from taps with coordinates (replay consent). Shown only when at least {h.min_sessions} sessions contributed.
            </p>
          </div>
          <div className="card">
            <h2>Taps by element</h2>
            {h.suppressed ? (
              <p className="muted">Hidden: fewer than {h.min_sessions} sessions tapped this screen in the period.</p>
            ) : h.targets.length === 0 ? (
              <p className="muted">No taps on this screen yet.</p>
            ) : (
              <TargetsTable targets={h.targets} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

function HeatPhone({ h }: { h: Heatmap }) {
  const vp = h.keyframe?.viewport;
  const phoneH = vp ? Math.min(640, Math.round((PHONE_W * vp.h) / vp.w)) : 560;
  const max = Math.max(1, ...h.cells.map((c) => c.n));
  const [hover, setHover] = useState<{ c: number; r: number; n: number } | null>(null);
  return (
    <div className="phone" style={{ height: phoneH + 20 }} aria-label={`tap heatmap of ${h.screen_id}`}>
      {h.keyframe ? (
        <div className="wire heat-under">
          {h.keyframe.nodes.map((n) => (
            <WireNode key={n.id} node={n} hit={false} />
          ))}
        </div>
      ) : (
        <div className="bar">{h.screen_id}</div>
      )}
      {h.suppressed ? (
        <div className="sensitive">Not enough sessions yet<br />(privacy threshold: {h.min_sessions})</div>
      ) : (
        <div className="heat" onMouseLeave={() => setHover(null)}>
          {h.cells.map((c) => (
            <div
              key={`${c.c}-${c.r}`}
              className="heat-cell"
              onMouseEnter={() => setHover(c)}
              style={{
                left: `${(c.c / h.grid.cols) * 100}%`,
                top: `${(c.r / h.grid.rows) * 100}%`,
                width: `${100 / h.grid.cols}%`,
                height: `${100 / h.grid.rows}%`,
                opacity: 0.15 + 0.75 * (c.n / max),
              }}
            />
          ))}
          {hover && (
            <div className="tip" style={{ left: `${((hover.c + 0.5) / h.grid.cols) * 100}%`, top: `${(hover.r / h.grid.rows) * 100}%` }}>
              {fmtNum(hover.n)} tap{hover.n === 1 ? '' : 's'}
            </div>
          )}
        </div>
      )}
      <div className="screen-pill">{h.screen_id}</div>
    </div>
  );
}

function TargetsTable({ targets }: { targets: Heatmap['targets'] }) {
  const max = Math.max(1, ...targets.map((t) => t.taps));
  return (
    <table>
      <thead>
        <tr><th>Element</th><th className="num">Taps</th><th style={{ width: '35%' }} /><th className="num">Sessions</th></tr>
      </thead>
      <tbody>
        {targets.map((t) => (
          <tr key={t.target_id}>
            <td>{t.target_id.startsWith('auto:') ? <span className="muted" title="Untagged area (grid cell)">{t.target_id}</span> : t.target_id}</td>
            <td className="num">{fmtNum(t.taps)}</td>
            <td><div style={{ height: 8, width: `${(t.taps / max) * 100}%`, background: 'var(--mark)', borderRadius: '0 4px 4px 0' }} /></td>
            <td className="num">{fmtNum(t.sessions)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Suspected UX issues from tap patterns. Heuristics, not proof — always check a replay. */
export function IssuesView({ api, project, days, onOpenSession }: { api: Api; project: string; days: number; onOpenSession: (id: string) => void }) {
  const { data, error, loading } = useAsync<Issues>(() => api.issues(project, days), [project, days]);
  if (error) return <div className="error">{error}</div>;
  if (!data) return <p className="muted">{loading ? 'Loading…' : ''}</p>;
  const Examples = ({ ids }: { ids: string[] }) => (
    <>
      {ids.map((id, i) => (
        <button key={id} className="linkish" onClick={() => onOpenSession(id)} title={`Open replay of session ${id}`}>
          replay {i + 1}
        </button>
      ))}
    </>
  );
  return (
    <>
      <div className="card">
        <h2><span className="badge crit">rage taps</span> Same element tapped 3+ times within 1 s</h2>
        {data.rage_taps.length === 0 ? (
          <p className="muted">None detected in the {lastDays(days)}.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Screen</th><th>Element</th><th className="num">Sessions</th><th>Examples</th></tr>
            </thead>
            <tbody>
              {data.rage_taps.map((r) => (
                <tr key={`${r.screen_id}/${r.target_id}`}>
                  <td>{r.screen_id}</td>
                  <td>{r.target_id}</td>
                  <td className="num">{fmtNum(r.sessions)}</td>
                  <td><Examples ids={r.example_sessions} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2><span className="badge warn">dead taps</span> Taps followed by no response within 2 s</h2>
        {data.dead_taps.length === 0 ? (
          <p className="muted">None detected in the {lastDays(days)}.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Screen</th><th>Element</th><th className="num">Dead / taps</th><th style={{ width: '22%' }}>Dead ratio</th><th className="num">Sessions</th><th>Examples</th></tr>
            </thead>
            <tbody>
              {data.dead_taps.map((d) => (
                <tr key={`${d.screen_id}/${d.target_id}`}>
                  <td>{d.screen_id}</td>
                  <td>{d.target_id}</td>
                  <td className="num">{fmtNum(d.dead)} / {fmtNum(d.taps)}</td>
                  <td title={`${(d.dead_ratio * 100).toFixed(1)}%`}>
                    <div className="ratio"><i style={{ width: `${d.dead_ratio * 100}%` }} /></div>
                  </td>
                  <td className="num">{fmtNum(d.sessions)}</td>
                  <td><Examples ids={d.example_sessions} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="note">Heuristics: a button that updates the screen without navigating or sending an event can look "dead". Confirm with a replay.</p>
      </div>
    </>
  );
}
