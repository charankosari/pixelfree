import { useEffect, useMemo, useState } from 'react';
import { fmtDuration, type LayoutNode, type SessionEvent } from '../api';

const PHONE_W = 280;

/**
 * Event-driven wireframe replay. When the SDK captured `layout_keyframe`s (protocol
 * §4b) the screen is drawn from the real component boxes; otherwise generic
 * placeholders derived from the screen id are shown and labelled as approximate.
 * Never pixels, text or images — only ids, kinds and geometry.
 */
export function Replay({ events }: { events: SessionEvent[] }) {
  const evs = useMemo(() => [...events].sort((a, b) => a.seq - b.seq), [events]);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [showLayoutEvents, setShowLayoutEvents] = useState(false);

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
  const keyframeCount = useMemo(() => evs.filter((e) => e.type === 'layout_keyframe').length, [evs]);
  if (evs.length === 0) return <p className="muted">No events in this session.</p>;
  const cur = evs[idx]!;
  const t0 = evs[0]!.client_ts;
  const kf = state.keyframe;
  const phoneH = kf?.viewport ? Math.min(640, Math.round((PHONE_W * kf.viewport.h) / kf.viewport.w)) : 560;
  const tapTarget = cur.type === 'tap' ? cur.target_id : null;

  return (
    <div className="replay">
      <div>
        <div className="phone" style={{ height: phoneH + 20 }} aria-label="wireframe replay">
          {kf?.nodes ? (
            <div className="wire" aria-label={`layout of ${state.screen}`}>
              {kf.nodes.map((n) => (
                <WireNode key={n.id} node={n} hit={tapTarget === n.id} />
              ))}
              <div className="screen-pill">{state.screen}</div>
            </div>
          ) : (
            <>
              <div className="bar">{state.screen ?? 'Unknown screen'}</div>
              <div style={{ transform: `translateY(${-Math.min(300, (state.scrollY ?? 0) * 0.3)}px)`, transition: 'transform .4s' }}>
                {blocksFor(state.screen ?? '').map((h, i) => (
                  <div key={i} className="block" style={{ height: h }} />
                ))}
              </div>
            </>
          )}
          {state.sensitive && <div className="sensitive">Sensitive screen<br />interactions and layout not recorded</div>}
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
        <input type="range" min={0} max={evs.length - 1} value={idx} onChange={(e) => setIdx(Number(e.target.value))} style={{ width: PHONE_W }} aria-label="seek" />
        <p className="note">
          {kf
            ? `Wireframe from ${kf.nodes?.length ?? 0} captured component boxes. No screenshots, text or images are collected.`
            : keyframeCount > 0
              ? 'No layout captured for this screen — showing placeholders.'
              : 'Approximate: this session has no layout keyframes (replay consent off or screens not instrumented).'}
        </p>
      </div>
      <div className="card timeline">
        <div className="toolbar" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: '0 auto 0 0' }}>
            Timeline · {evs.length} events · {fmtDuration(evs[evs.length - 1]!.client_ts - t0)}
          </h2>
          {keyframeCount > 0 && (
            <label className="muted" style={{ fontSize: 12 }}>
              <input type="checkbox" checked={showLayoutEvents} onChange={(e) => setShowLayoutEvents(e.target.checked)} /> layout events
            </label>
          )}
        </div>
        <ul>
          {evs.map((e, i) =>
            e.type === 'layout_keyframe' && !showLayoutEvents ? null : (
              <li key={e.id} className={i === idx ? 'current' : i > idx ? 'future' : ''} onClick={() => setIdx(i)}>
                <span className="muted">+{fmtDuration(e.client_ts - t0)}</span>
                <span>{typeBadge(e)}</span>
                <span>{describe(e)}</span>
              </li>
            ),
          )}
        </ul>
      </div>
    </div>
  );
}

export function WireNode({ node, hit }: { node: LayoutNode; hit: boolean }) {
  const style = {
    left: `${node.x * 100}%`,
    top: `${node.y * 100}%`,
    width: `${node.w * 100}%`,
    height: `${node.h * 100}%`,
  };
  const label = node.h * 560 > 14 && node.w * PHONE_W > 40;
  return (
    <div className={`wn wn-${node.kind}${hit ? ' wn-hit' : ''}`} style={style} title={`${node.kind} · ${node.id}`}>
      {node.kind === 'text' && <TextLines />}
      {node.kind === 'list' && <TextLines n={4} />}
      {label && (node.kind === 'button' || node.kind === 'input') && <span className="wn-label">{node.id}</span>}
    </div>
  );
}

function TextLines({ n = 2 }: { n?: number }) {
  return (
    <div className="wn-lines">
      {Array.from({ length: n }, (_, i) => (
        <i key={i} style={{ width: i === n - 1 ? '60%' : '100%' }} />
      ))}
    </div>
  );
}

interface ReplayState {
  screen?: string;
  sensitive: boolean;
  background: boolean;
  scrollY?: number;
  keyframe?: SessionEvent;
}

function deriveState(evs: SessionEvent[], idx: number): ReplayState {
  const s: ReplayState = { sensitive: false, background: false };
  for (let i = 0; i <= idx && i < evs.length; i++) {
    const e = evs[i]!;
    if (e.type === 'screen_view') {
      s.screen = e.screen_id ?? undefined;
      s.sensitive = !!e.sensitive;
      s.scrollY = 0;
      s.keyframe = undefined;
    } else if (!s.screen && e.screen_id) s.screen = e.screen_id;
    if (e.type === 'scroll_summary') s.scrollY = e.max_offset_y ?? 0;
    if (e.type === 'app_background') s.background = true;
    if (e.type === 'app_foreground' || e.type === 'session_start') s.background = false;
    if (e.type === 'layout_keyframe' && e.screen_id === s.screen && e.nodes?.length) s.keyframe = e;
  }
  if (!s.keyframe && s.screen && !s.sensitive) s.keyframe = nearestKeyframe(evs, idx, s.screen);
  return s;
}

/**
 * Keyframes arrive ~300 ms after the screen_view and identical ones are deduped by the
 * SDK, so look ahead to the end of this screen visit, then back to earlier visits.
 */
function nearestKeyframe(evs: SessionEvent[], idx: number, screen: string): SessionEvent | undefined {
  for (let i = idx + 1; i < evs.length; i++) {
    const e = evs[i]!;
    if (e.type === 'screen_view') break;
    if (e.type === 'layout_keyframe' && e.screen_id === screen && e.nodes?.length) return e;
  }
  for (let i = idx; i >= 0; i--) {
    const e = evs[i]!;
    if (e.type === 'layout_keyframe' && e.screen_id === screen && e.nodes?.length) return e;
  }
  return undefined;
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
  if (e.type === 'layout_keyframe') return <span className="badge">layout</span>;
  if (e.type === 'request_summary')
    return <span className={`badge${e.status_class === 0 || e.status_class === 5 ? ' crit' : ''}`}>request</span>;
  if (e.type === 'startup_summary') return <span className="badge">startup</span>;
  if (e.type === 'frame_summary') return <span className={`badge${(e.frozen_frames ?? 0) > 0 ? ' warn' : ''}`}>frames</span>;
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
    case 'layout_keyframe':
      return `${e.screen_id}: ${e.nodes?.length ?? 0} components`;
    case 'request_summary':
      return `${e.method ?? ''} ${e.host ?? ''}${e.route ?? ''} → ${e.status_class ? `${e.status_class}xx` : 'network error'} in ${fmtDuration(e.duration_ms)}`;
    case 'startup_summary':
      return `${e.start_kind ?? ''} start in ${fmtDuration(e.duration_ms)}`;
    case 'frame_summary':
      return `${e.frames ?? 0} frames, ${e.slow_frames ?? 0} slow, ${e.frozen_frames ?? 0} frozen`;
    default:
      return e.screen_id ?? '';
  }
}
