// Turns events into counts. Works on the new part of a visit and continues from where the last
// part ended, so a visit may arrive in any number of uploads. A visit always counts as having
// left from the page it was last seen on; when it goes on, that count moves along.

/** A pause longer than this is not time spent: the user walked away. */
const MAX_PAUSE = 5 * 60_000;
/** Pages 1 to STEPS of a visit are counted one by one, everything after that together. */
export const STEPS = 8;
/** A path is the first PATH pages of a visit. */
export const PATH = 6;
/** Scroll depth is counted in stretches of this many px. */
export const STRETCH = 40;
/** This many pages of a visit are listed with it. */
const LISTED = 40;

/** This many different events of a visit are remembered, with the page they happened on, for funnels. */
const SAID = 100;

/** Durations are counted in steps of 10%, so a median or a 95th percentile is right to about 5%. */
export const bucketOf = (ms) => Math.round(Math.log(Math.min(600_000, Math.max(0, ms)) + 1) / Math.log(1.1));
export const bucketMs = (b) => Math.round(1.1 ** b - 1);

export const dayOf = (ts) => new Date(ts).toISOString().slice(0, 10).replaceAll('-', '');
const clean = (v) => v.toWellFormed().replace(/[\u0000-\u001f|]/g, ' ').trim().slice(0, 64);
const OPENED = /(^|_)(viewed|view|opened|shown|visited|seen)$/;
const COUNTABLE_NUMBER = /(^|_)(id|page|step|level|index|no|number)$/;

/** Which details of an event are worth a count each: names and ids, not amounts. */
function* details(props) {
  for (const [k, v] of Object.entries(props ?? {})) {
    if (typeof v === 'string') {
      const c = clean(v);
      if (c) yield [k, c];
    } else if (Number.isInteger(v) && COUNTABLE_NUMBER.test(k)) yield [k, String(v)];
  }
}

/** Where in a part a tap landed, in spots of 4 to 8 px. Comparable between phones of different width. */
function spot(v, size) {
  const e = Math.min(9, Math.max(0, Math.ceil(Math.log2(size / 8)))), many = 2 ** e;
  return `${e}.${Math.min(many - 1, Math.max(0, Math.floor(v * many)))}`;
}
/** "5.12" → the middle of spot 12 of 32 */
export function middle(s) {
  const [e, i] = s.split('.').map(Number);
  return (i + 0.5) / 2 ** e;
}

export const newVisit = (sid, user, first, device, app) => ({
  id: sid, u: user, d: dayOf(first), a: first, z: first, ms: 0, n: 0, taps: 0, o: device, v: app,
  step: 0, path: [], page: null, since: null, deep: null, dev: null, on: {}, onTs: 0, says: [], seen: [], cold: [],
});

/**
 * Counts the events of one visit that were never counted before, in order.
 * v, user: stored state, changed here. out.add(key, n, ms); out.met(day, what, user): who was there.
 * lookOf(key) → { at, nodes, wide }
 */
export function count(v, user, events, { pages, out, lookOf }) {
  const day = `d/${v.d}/`;
  const left = (n) => {
    if (!v.page) return;
    out.add(`${day}x|${Math.min(v.step, STEPS + 1)}|${v.page}`, n, 0);
    out.add(`${day}w|${v.path.slice(0, PATH).join('>')}`, n, 0);
  };
  const scrolledTo = (y) => {
    if (!v.page || !v.dev) return; // phone or computer is known once a layout arrives
    const deep = Math.min(2500, Math.max(0, Math.floor(y / STRETCH)));
    if (v.deep !== null && deep <= v.deep) return;
    if (v.deep !== null) out.add(`y/${v.page}|${v.dev}|${v.deep}`, -1, 0);
    out.add(`y/${v.page}|${v.dev}|${deep}`, 1, 0);
    v.deep = deep;
  };
  /** An item is on screen. Counted once per page opened, even if both the address and an event name it. */
  const show = (what, value, ts) => {
    v.onTs = ts;
    if (v.on[what] === value) return;
    v.on[what] = value;
    out.add(`${day}i|${what}|viewed|${value}`, 1, 0);
    out.met(v.d, `i|${what}|${value}`, user);
  };

  if (!v.n) {
    out.add(`${day}visits`, 1, 0);
    out.add(`${day}o|${v.o}`, 1, 0);
    if (!user.visits) out.add(`${day}new`, 1, 0);
    user.visits++;
    user.sids = [v.id, ...user.sids].slice(0, 100);
  }
  out.met(v.d, 'all', user);

  for (const e of events) {
    v.z = Math.max(v.z, e.ts);
    if (v.since !== null && e.ts > v.since) {
      const ms = Math.min(MAX_PAUSE, Math.round(e.ts - v.since));
      v.ms += ms;
      user.ms += ms;
      out.add(`${day}visits`, 0, ms);
      if (v.page) out.add(`${day}p|${v.page}`, 0, ms);
      for (const what in v.on) out.add(`${day}i|${what}|viewed|${v.on[what]}`, 0, ms);
    }
    // A scroll is dated from when it began, so time never moves backwards.
    v.since = e.type === 'app_background' ? null : Math.max(e.ts, v.since ?? 0);

    if (e.type === 'screen_view') {
      const { key, items } = pages.read(e.screen_id);
      // A page may announce its item just before its own screen_view arrives.
      if (e.ts - v.onTs > 1000) v.on = {};
      if (key !== v.page) {
        left(-1);
        v.step = Math.min(30_000, v.step + 1);
        out.add(`${day}m|${Math.min(v.step, STEPS + 1)}|${v.page ?? ''}|${key}`, 1, 0);
        v.path = [...v.path, key].slice(0, LISTED);
        v.page = key;
        left(1);
        v.deep = null;
        scrolledTo(0);
      }
      out.add(`${day}p|${key}`, 1, 0);
      out.met(v.d, `p|${key}`, user);
      for (const what in items) show(what, clean(items[what]), e.ts);
    } else if (e.type === 'screen_tree') {
      v.dev = e.wide ? 'wide' : 'phone';
      if (pages.read(e.screen_id).key === v.page) scrolledTo(Math.max(0, ...Object.values(e.scroll ?? {}).map((p) => p[1])));
    } else if (e.type === 'scroll_sample') {
      if (pages.read(e.screen_id).key === v.page) scrolledTo(e.samples.reduce((m, p) => Math.max(m, p[1]), 0));
    } else if (e.type === 'tap') {
      v.taps++;
      const page = e.screen_id ? pages.read(e.screen_id).key : v.page ?? '/', outside = e.target_id.startsWith('auto:');
      out.add(`${day}t|${page}|${outside ? 'auto:' : e.target_id}`, 1, 0);
      const look = e.look && e.nx !== undefined && lookOf(e.look), i = look ? look.at.get(e.node) : undefined;
      if (i !== undefined) out.add(`h/${page}|${look.wide ? 'wide' : 'phone'}|${e.node}|${spot(e.nx, look.nodes[i].w)}|${spot(e.ny, look.nodes[i].h)}|${outside ? 'o' : ''}`, 1, 0);
    } else if (e.type === 'custom') {
      out.add(`${day}c|${e.name}`, 1, 0);
      v.says ??= []; // visits stored by version 0.1 do not have it
      if (v.says.length < SAID && !v.says.some(([at, name]) => at === v.path.length && name === e.name)) v.says.push([v.path.length, e.name]);
      for (const [what, value] of details(e.props)) {
        if (OPENED.test(e.name)) show(what, value, e.ts);
        else out.add(`${day}i|${what}|${e.name}|${value}`, 1, 0);
      }
    } else if (e.type === 'error_summary') out.add(`${day}r|${e.error_type}`, 1, 0);
    else if (e.type === 'startup_summary') out.add(`${day}a|${e.start_kind}|${bucketOf(e.duration_ms)}`, 1, 0);
    else if (e.type === 'request_summary') out.add(`${day}q|${e.method}|${e.host}|${e.route}|${e.status_class}|${bucketOf(e.duration_ms)}`, 1, 0);
    else if (e.type === 'frame_summary') {
      const page = pages.read(e.screen_id).key;
      for (const [what, n] of [['all', e.frames], ['slow', e.slow_frames], ['frozen', e.frozen_frames]]) out.add(`${day}f|${page}|${what}`, Math.min(1e7, n), 0);
    }
  }
  v.n += events.length;
  user.last = Math.max(user.last, v.z);
  user.os = v.o;
}
