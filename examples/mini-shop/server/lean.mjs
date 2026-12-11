// The final form of a visit: one small binary block. Made once the visit is over.
//
// Keeps what the admin shows and drops what can be worked out again (previous page, window
// position of a tap) or nobody can see: times are kept to 50 ms, tap positions to 1/128 of the
// tapped part, scrolling as the few points its curve bends at.
import { brotliCompress, brotliDecompressSync, constants } from 'node:zlib';
import { promisify } from 'node:util';

const brotli = promisify(brotliCompress);
const TAP = 0, VIEW = 1, SCROLL = 2, TREE = 3, SAY = 4, AT_SCREEN = 5, AT_LOOK = 6, START = 7, AWAY = 8, BACK = 9;
const PLAIN = { session_start: START, app_background: AWAY, app_foreground: BACK };
const TICK = 50, PX = 4, FINE = 128;
const STREAMS = ['op', 'time', 'ref', 'node', 'target', 'x', 'y', 'count', 'st', 'sx', 'sy'];
/** Not kept: derived, or the same for every event of a type. */
const IMPLIED = new Set(['id', 'session_id', 'seq', 'ts', 'type', 'purpose', 'screen_id', 'prev_screen_id', 'foreground_ms']);

/** The points a line through the others would miss by more than `slack` px. */
export function bends(s, slack = 6) {
  const keep = new Set([0, s.length - 1]), todo = [[0, s.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    let worst = slack, at = -1;
    for (let i = a + 1; i < b; i++) {
      const f = (s[i][0] - s[a][0]) / (s[b][0] - s[a][0] || 1);
      const miss = Math.max(...[1, 2].map((k) => Math.abs(s[i][k] - s[a][k] - f * (s[b][k] - s[a][k]))));
      if (miss > worst) [worst, at] = [miss, i];
    }
    if (at > 0) {
      keep.add(at);
      todo.push([a, at], [at, b]);
    }
  }
  return s.filter((_, i) => keep.has(i));
}

/** nodeIds: look number → list of the ids of its parts. */
export async function toLean(events, nodeIds) {
  const out = Object.fromEntries(STREAMS.map((k) => [k, []]));
  const put = (k, v) => { for (v = Math.round(v); v > 127; v = Math.floor(v / 128)) out[k].push((v % 128) | 128); out[k].push(v) };
  const signed = (k, v) => put(k, v < 0 ? -2 * v - 1 : 2 * v);
  const texts = [], known = new Map(), say = [];
  const ref = (t) => { if (!known.has(t)) { known.set(t, texts.length); texts.push(t) } return known.get(t) };
  const list = [...events].sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  const sampled = list.some((e) => e.type === 'scroll_sample');
  const t0 = list[0]?.ts ?? 0;
  let clock = 0, screen, look;
  for (const e of list) {
    if (e.type === 'scroll_summary' && sampled) continue;
    const extra = Object.fromEntries(Object.entries(e).filter(([k]) => !IMPLIED.has(k)));
    const only = (...keys) => Object.keys(extra).every((k) => keys.includes(k));
    const step = (op) => {
      const now = Math.round((e.ts - t0) / TICK);
      put('op', op); put('time', now - clock); clock = now;
    };
    const opens = e.type === 'screen_view' && only();
    if (!opens && e.screen_id !== screen && e.screen_id !== undefined) { put('op', AT_SCREEN); put('ref', ref(screen = e.screen_id)) }
    if (e.type === 'tap' || e.type === 'screen_tree') if (e.look && e.look !== look) { put('op', AT_LOOK); put('ref', look = e.look) }
    const node = e.type === 'tap' && e.look ? nodeIds(e.look)?.indexOf(e.node) ?? -1 : -1;

    if (opens) { step(VIEW); put('ref', ref(screen = e.screen_id)) }
    else if (e.type === 'tap' && (node >= 0 || !e.node)) {
      step(TAP); put('node', node + 1);
      put('target', e.target_id.startsWith('auto:') ? 0 : e.target_id === e.node ? 1 : ref(e.target_id) + 2);
      if (node >= 0) for (const [k, v] of [['x', e.nx], ['y', e.ny]]) put(k, Math.min(FINE - 1, Math.max(0, Math.floor((v ?? .5) * FINE))));
    } else if (e.type === 'scroll_sample' && only('node', 'samples')) {
      const s = bends(e.samples);
      step(SCROLL); put('ref', ref(e.node)); put('count', s.length);
      let p = [0, 0, 0];
      for (const [t, y, x] of s) {
        const now = [Math.round(t / TICK), Math.round(y / PX), Math.round((x ?? 0) / PX)];
        put('st', Math.max(0, now[0] - p[0])); signed('sy', now[1] - p[1]); signed('sx', now[2] - p[2]); p = now;
      }
    } else if (e.type === 'screen_tree' && only('look', 'scroll')) {
      const moved = Object.entries(e.scroll ?? {});
      step(TREE); put('count', moved.length);
      for (const [id, [x, y]] of moved) { put('ref', ref(id)); signed('sx', x / PX); signed('sy', y / PX) }
    } else if (e.type in PLAIN && only()) step(PLAIN[e.type]);
    else { step(SAY); say.push({ type: e.type, ...extra }) }
  }
  const head = Buffer.from(JSON.stringify([t0, texts, say, STREAMS.map((k) => out[k].length)]));
  const size = Buffer.alloc(4); size.writeUInt32LE(head.length);
  const all = Buffer.concat([size, head, ...STREAMS.map((k) => Buffer.from(out[k]))]);
  return brotli(all, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: all.length } });
}

/** The look numbers a block refers to are only known after reading it, so nodeIds may be async. */
export async function fromLean(block, nodeIds) {
  const all = brotliDecompressSync(block), end = 4 + all.readUInt32LE(0);
  const [t0, texts, say, sizes] = JSON.parse(all.subarray(4, end).toString('utf8'));
  const pos = {}; let at = end;
  STREAMS.forEach((k, i) => { pos[k] = at; at += sizes[i] });
  const stop = pos.time;
  const get = (k) => { let v = 0, m = 1, b; do { b = all[pos[k]++]; v += (b & 127) * m; m *= 128 } while (b & 128); return v };
  const signed = (k) => { const v = get(k); return v % 2 ? -(v + 1) / 2 : v / 2 };
  const events = []; let clock = 0, screen, look, said = 0;
  while (pos.op < stop) {
    const op = get('op');
    if (op === AT_SCREEN) { screen = texts[get('ref')]; continue }
    if (op === AT_LOOK) { look = get('ref'); continue }
    clock += get('time');
    const e = { seq: events.length + 1, ts: t0 + clock * TICK };
    if (op === VIEW) Object.assign(e, { type: 'screen_view', screen_id: screen = texts[get('ref')] });
    else if (op === TAP) {
      const node = get('node'), target = get('target');
      Object.assign(e, { type: 'tap', screen_id: screen });
      if (node) Object.assign(e, { look, node: (await nodeIds(look))?.[node - 1], nx: (get('x') + .5) / FINE, ny: (get('y') + .5) / FINE });
      e.target_id = target === 0 ? 'auto:' : target === 1 ? e.node : texts[target - 2];
    } else if (op === SCROLL) {
      Object.assign(e, { type: 'scroll_sample', screen_id: screen, node: texts[get('ref')], samples: [] });
      const p = [0, 0, 0];
      for (let n = get('count'); n > 0; n--) e.samples.push([(p[0] += get('st')) * TICK, (p[1] += signed('sy')) * PX, (p[2] += signed('sx')) * PX]);
    } else if (op === TREE) {
      Object.assign(e, { type: 'screen_tree', screen_id: screen, look, scroll: {} });
      for (let n = get('count'); n > 0; n--) e.scroll[texts[get('ref')]] = [signed('sx') * PX, signed('sy') * PX];
    } else if (op === SAY) Object.assign(e, { screen_id: screen }, say[said++]);
    else {
      e.type = Object.keys(PLAIN).find((k) => PLAIN[k] === op);
      if (screen) e.screen_id = screen;
    }
    events.push(e);
  }
  return events;
}
