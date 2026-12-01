import { useEffect, useMemo, useState } from 'react';
import { fmtDuration, type SessionEvent } from '../api';

/**
 * Event-driven wireframe replay. No layout templates exist yet (Phase 4), so each
 * screen is drawn as generic placeholder blocks derived from its id — an explicit
 * approximation, never pixels.
 */
export function Replay({ events }: { events: SessionEvent[] }) {
  const evs = useMemo(() => [...events].sort((a, b) => a.seq - b.seq), [events]);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);

  useEffect(() => {
    setIdx(0);
    setPlaying(false);
  }, [events]);

  useEffect(() => {
    if (!playing) return;
    if (idx >= evs.length - 1) {
      setPlaying(false);
      return;
    }
    const gap = (evs[idx + 1]!.client_ts - evs[idx]!.client_ts) / speed;
    const t = setTimeout(() => setIdx((i) => i + 1), Math.min(1500, Math.max(250, gap)));
    return () => clearTimeout(t);
  }, [playing, idx, evs, speed]);

  const state = useMemo(() => deriveState(evs, idx), [evs, idx]);
  if (evs.length === 0) return <p className="muted">No events in this session.</p>;
  const cur = evs[idx]!;
  const t0 = evs[0]!.client_ts;

  return (
    <div className="replay">
      <div>
        <div className="phone" aria-label="wireframe replay">
          <div className="bar">{state.screen ?? 'Unknown screen'}</div>
          <div style={{ transform: `translateY(${-Math.min(300, (state.scrollY ?? 0) * 0.3)}px)`, transition: 'transform .4s' }}>
            {blocksFor(state.screen ?? '').map((h, i) => (
              <div key={i} className="block" style={{ height: h }} />
            ))}
          </div>
          {state.sensitive && <div className="sensitive">Sensitive screen<br />interactions not recorded</div>}
          {cur.type === 'tap' && cur.x != null && cur.y != null && (
            <div key={cur.id} className="tapdot" style={{ left: `${cur.x * 100}%`, top: `${cur.y * 100}%` }} />
          )}
          {cur.type === 'tap' && (
            <div className="taplabel">
              <span>
                tap · {cur.target_id}
                {cur.x == null ? ' (no coordinates — replay consent off)' : ''}
              </span>
            </div>
          )}
          {state.background && <div className="bg">App in background</div>}
        </div>
        <div className="controls">
          <button onClick={() => setIdx((i) => Math.max(0, i - 1))} disabled={idx === 0} aria-label="previous event">◀</button>
          <button className="primary" onClick={() => (idx >= evs.length - 1 ? (setIdx(0), setPlaying(true)) : setPlaying((p) => !p))}>
            {playing ? 'Pause' : idx >= evs.length - 1 ? 'Replay' : 'Play'}
          </button>
          <button onClick={() => setIdx((i) => Math.min(evs.length - 1, i + 1))} disabled={idx >= evs.length - 1} aria-label="next event">▶</button>
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="speed">
            {[1, 2, 4, 8].map((s) => (
              <option key={s} value={s}>{s}×</option>
            ))}
          </select>
        </div>
        <input
          type="range"
          min={0}
          max={evs.length - 1}
          value={idx}
          onChange={(e) => setIdx(Number(e.target.value))}
          style={{ width: 280 }}
          aria-label="seek"
        />
        <p className="note">Approximate wireframe from events. No screenshots are collected; layouts are placeholders.</p>
      </div>
      <div className="card timeline">
        <h2>Timeline · {evs.length} events · {fmtDuration(evs[evs.length - 1]!.client_ts - t0)}</h2>
        <ul>
          {evs.map((e, i) => (
            <li key={e.id} className={i === idx ? 'current' : i > idx ? 'future' : ''} onClick={() => setIdx(i)}>
              <span className="muted">+{fmtDuration(e.client_ts - t0)}</span>
              <span>{typeBadge(e)}</span>
              <span>{describe(e)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function deriveState(evs: SessionEvent[], idx: number) {
  let screen: string | undefined;
  let sensitive = false;
  let background = false;
  let scrollY: number | undefined;
  for (let i = 0; i <= idx && i < evs.length; i++) {
    const e = evs[i]!;
    if (e.type === 'screen_view') {
      screen = e.screen_id ?? undefined;
      sensitive = !!e.sensitive;
      scrollY = 0;
    } else if (!screen && e.screen_id) screen = e.screen_id;
    if (e.type === 'scroll_summary') scrollY = e.max_offset_y ?? 0;
    if (e.type === 'app_background') background = true;
    if (e.type === 'app_foreground' || e.type === 'session_start') background = false;
  }
  return { screen, sensitive, background, scrollY };
}

function blocksFor(screen: string): number[] {
  let h = 2166136261;
  for (let i = 0; i < screen.length; i++) h = Math.imul(h ^ screen.charCodeAt(i), 16777619);
  const out: number[] = [];
  for (let i = 0; i < 12; i++) {
    h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
    out.push([24, 40, 90, 140, 56][Math.abs(h) % 5]!);
  }
  return out;
}

function typeBadge(e: SessionEvent) {
  if (e.type === 'error_summary') return <span className="badge crit">error</span>;
  if (e.type === 'app_background' || e.type === 'app_foreground') return <span className="badge">{e.type.replace('app_', '')}</span>;
  return <span className="badge">{e.type.replace('_summary', '').replace('_', ' ')}</span>;
}

function describe(e: SessionEvent): string {
  switch (e.type) {
    case 'screen_view':
      return `${e.screen_id}${e.sensitive ? ' (sensitive)' : ''}`;
    case 'tap':
      return `${e.target_id}${e.x != null ? ` @ ${Math.round(e.x * 100)}%, ${Math.round((e.y ?? 0) * 100)}%` : ''}`;
    case 'scroll_summary':
      return `${e.target_id} to ${Math.round(e.max_offset_y ?? 0)}px in ${fmtDuration(e.duration_ms)}`;
    case 'custom':
      return `${e.name}${e.props && Object.keys(e.props).length ? ' ' + JSON.stringify(e.props) : ''}`;
    case 'error_summary':
      return `${e.error_type}${e.handled ? ' (handled)' : ' (uncaught)'}`;
    case 'app_background':
      return `after ${fmtDuration(e.foreground_ms)} in foreground`;
    default:
      return e.screen_id ?? '';
  }
}
