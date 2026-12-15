// Receives uploads, counts them, and answers every question of the dashboard.
//
// Counted right away, so showing them never reads visits again:
//   d/<day>/…                        visits, pages, items, moves, exits, paths, taps, events
//   h/<page>|<device>|<part>|<spot>  touch heatmap of all users together
//   y/<page>|<device>|<depth>        how far people scrolled
// Documents:
//   s/<day>|<what>   who was there (sketch.mjs)     u/<user>           one small record per user
//   v/<visit>        where a visit stands           t/<time>|<visit>   visits by start time
//   l/<page>|<hash>  a layout                       k/<page>|<device>  layouts of a page in use
//   w/<visit>|<seq>  uploads of a visit that is still going on
// Cold storage, which may be another database:
//   c/<day>|…        finished visits with every exact tap, many to a block
//
// Run one engine per database: it keeps what it is working on in memory.
import { randomBytes } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { fromCold, toCold } from './cold.mjs';
import { bucketMs, count, dayOf, newVisit, PATH, STEPS, STRETCH } from './count.mjs';
import { chunks, openDb, under } from './db/index.mjs';
import { place, placeExact } from './heat.mjs';
import { checkRules, Pages } from './pages.mjs';
import { randomHash, Sketch, userHash } from './sketch.mjs';

const DAY = 86_400_000;
/** A funnel reads visits one by one, so it stops after this many of the latest. */
const FUNNEL_VISITS = 50_000;
const text = (v) => Buffer.from(JSON.stringify(v));
const read = (b) => b && JSON.parse(b.toString('utf8'));
const pack = (v) => deflateRawSync(text(v), { level: 6 });
const unpack = (b) => read(inflateRawSync(b));
const stamp = (ts) => String(Math.max(0, Math.round(ts))).padStart(14, '0');
/** "l/<page>|<hash>" without the last part */
const beforeBar = (k) => k.slice(0, k.lastIndexOf('|'));

/** Keeps the most recently used entries. */
class Recent extends Map {
  constructor(max) {
    super();
    this.max = max;
  }
  get(k) {
    const v = super.get(k);
    if (v !== undefined) {
      super.delete(k);
      super.set(k, v);
    }
    return v;
  }
  set(k, v) {
    super.delete(k);
    super.set(k, v);
    if (this.size > this.max) super.delete(this.keys().next().value);
    return this;
  }
}

const within = (ranges, n) => ranges.some(([a, b]) => n >= a && n <= b);
/** Adds numbers to [[from, to], …], both ends included. */
function addRanges(ranges, numbers) {
  const out = [];
  for (const r of [...ranges, ...numbers.map((n) => [n, n])].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else out.push([...r]);
  }
  return out;
}

/**
 * url:       where counts live                 coldUrl:  where finished visits go (default: same place)
 * keepDays:  how long single visits are kept   countDays: how long daily counts are kept
 * idle:      a visit is over after this many ms without an upload
 * rest:      answers stay the same for at least this many ms
 */
export async function openEngine(url, { coldUrl, keepDays = 30, countDays = 400, idle = 30 * 60_000, rest = 1000 } = {}) {
  const db = await openDb(url), cold = coldUrl && coldUrl !== url ? await openDb(coldUrl) : db;
  const settings = { rules: [], items: {}, ...read((await db.get(['cfg'])).get('cfg')) };
  const pages = new Pages(settings.rules);

  // What is being worked on. It can all be loaded again, so after an error it is simply dropped.
  const visits = new Recent(60_000), users = new Recent(60_000), sketches = new Recent(40_000), looks = new Recent(1_500);
  const days = new Recent(420), heats = new Recent(120), blocks = new Recent(20), answers = new Recent(100);
  const lists = new Map(); // "k/<page>|<device>" → layouts in use: h hash, n times seen, c parts, t last day, base
  const running = new Map(); // visit → when its last upload came
  let changes = 0, stale = true;

  /** Saving and filling the caches of counts take turns: no upload is missed or added twice. */
  let turn = Promise.resolve();
  const inTurn = (job) => {
    const mine = turn.then(job);
    turn = mine.catch(() => {});
    return mine;
  };
  function forget() {
    for (const c of [visits, users, sketches, looks, days, heats, answers]) c.clear();
    stale = true;
  }
  async function loadLists() {
    if (!stale) return;
    lists.clear();
    for (const [k, v] of await db.docs(...under('k/'))) lists.set(k, read(v));
    stale = false;
  }
  await loadLists();
  for (const [k] of await db.docs(...under('w/'))) running.set(beforeBar(k).slice(2), 0);

  /** Cached or stored values for `keys`. make(key, bytes or undefined) reads the stored form. */
  async function load(cache, keys, make) {
    const out = new Map(keys.map((k) => [k, cache.get(k)])), missing = [...out].filter(([, v]) => v === undefined).map(([k]) => k);
    for (const part of chunks(missing, 2000)) {
      const found = await db.get(part);
      for (const k of part) out.set(k, make(k, found.get(k)));
    }
    return out;
  }

  // ── layouts ──
  // Most layouts of a page differ from an earlier one in a few parts, so only the difference is stored.
  // Stored form: 1 byte version, 2 bytes last day used, 16 bytes hash it differs from (or spaces), data.
  const tail = (raw) => (raw.length > 32_000 ? raw.subarray(raw.length - 32_000) : raw);
  function asLook(raw, day) {
    const { v, n } = read(raw);
    return { viewport: v, nodes: n, wide: v.w >= 600, at: new Map(n.map((x, i) => [x.id, i])), raw, day };
  }
  async function readLook(key, bytes) {
    const base = bytes.toString('latin1', 3, 19).trim(), body = bytes.subarray(19);
    const from = base && (await lookOf(`${beforeBar(key)}|${base}`));
    return asLook(inflateRawSync(body, from ? { dictionary: tail(from.raw) } : {}), bytes.readUInt16LE(1));
  }
  function lookBytes(base, body, day) {
    const head = Buffer.alloc(19, ' ');
    head[0] = 1;
    head.writeUInt16LE(day, 1);
    head.write(base, 3, 'latin1');
    return Buffer.concat([head, body]);
  }
  /** key: "<page>|<hash>" */
  async function lookOf(key) {
    const had = looks.get(key);
    if (had) return had;
    const bytes = (await db.get([`l/${key}`])).get(`l/${key}`);
    if (!bytes) return undefined;
    const look = await readLook(key, bytes);
    looks.set(key, look);
    return look;
  }

  // ── receiving ──
  const queue = [];
  let working = false;
  /** upload: a checked batch. Resolves with the number of new events once they are safely stored. */
  function accept(upload) {
    return new Promise((done, failed) => {
      queue.push({ upload, done, failed });
      if (!working) {
        working = true;
        void work();
      }
    });
  }
  async function work() {
    await null; // what arrives together is saved together
    while (queue.length) {
      const some = queue.splice(0, 400);
      const trySave = (list) => inTurn(() => save(list.map((q) => q.upload)).catch((e) => { forget(); throw e }));
      try {
        const n = await trySave(some);
        some.forEach((q, i) => q.done(n[i]));
      } catch (e) {
        if (e.fromDb || some.length === 1) some.forEach((q) => q.failed(e));
        else {
          // One of them cannot be read: find it, keep the rest.
          for (const q of some) await trySave([q]).then((n) => q.done(n[0]), q.failed);
        }
      }
    }
    working = false;
  }

  async function save(uploads) {
    await loadLists();
    const fresh = uploads.map(() => 0), parts = new Map();
    uploads.forEach((u, i) => {
      for (const e of u.events) {
        const sid = e.session_id.toLowerCase();
        let p = parts.get(sid);
        if (!p) parts.set(sid, (p = { sid, anon: u.anon_id.toLowerCase(), os: u.device.platform, app: u.app.version, events: [] }));
        p.events.push([{ ...e }, i]);
      }
    });
    const list = [...parts.values()];
    const [vs, us] = await Promise.all([
      load(visits, list.map((p) => `v/${p.sid}`), (_, b) => read(b)),
      load(users, list.map((p) => `u/${p.anon}`), (k, b) => ({ first: 0, last: 0, visits: 0, ms: 0, sids: [], ...read(b), id: k.slice(2), hash: userHash(k.slice(2)) })),
    ]);

    const add = new Map(), put = new Map(), met = new Map(), touched = [];
    const out = {
      add(k, n, ms) {
        const t = add.get(k);
        if (t) {
          t[0] += n;
          t[1] += ms;
        } else add.set(k, [n, ms]);
      },
      met(day, what, user) {
        const k = `s/${day}|${what}`;
        if (!met.has(k)) met.set(k, new Set());
        met.get(k).add(user.hash);
      },
    };
    for (const p of list) {
      let v = vs.get(`v/${p.sid}`);
      const taken = new Set();
      const events = p.events.filter(([e, i]) => {
        if ((v && within(v.seen, e.seq)) || taken.has(e.seq)) return false;
        taken.add(e.seq);
        fresh[i]++;
        return true;
      }).map(([e]) => e).sort((a, b) => a.seq - b.seq);
      if (!events.length) continue;
      const user = us.get(`u/${p.anon}`), first = events.reduce((m, e) => Math.min(m, e.ts), Infinity);
      user.first = user.first ? Math.min(user.first, first) : first;
      if (!v) {
        v = newVisit(p.sid, p.anon, first, p.os, p.app);
        put.set(`t/${stamp(v.a)}|${v.id}`, Buffer.alloc(0));
      }
      v.seen = addRanges(v.seen, [...taken]);
      touched.push({ v, user, events: events.filter((e) => e.type !== 'layout_keyframe'), looks: new Map() });
    }
    if (!touched.length) return fresh;

    await learnLooks(touched, put);
    for (const t of touched) count(t.v, t.user, t.events, { pages, out, lookOf: (k) => t.looks.get(k) });

    const who = await load(sketches, [...met.keys()], (_, b) => Sketch.from(b));
    for (const [k, hashes] of met) {
      const s = who.get(k);
      let changed = false;
      for (const h of hashes) changed = s.add(h) || changed;
      if (changed) put.set(k, s.bytes());
    }
    for (const { v, user, events } of touched) {
      const { id, hash, ...rest } = user;
      put.set(`v/${v.id}`, text(v));
      put.set(`u/${id}`, text(rest));
      if (events.length) put.set(`w/${v.id}|${String(events[0].seq).padStart(9, '0')}`, pack(events.map(({ id: _, session_id, purpose, prev_screen_id, wide, ...e }) => e)));
    }
    const adding = [...add].filter(([, t]) => t[0] || t[1]).map(([k, t]) => [k, ...t]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    await db.commit({ add: adding, put: [...put] });

    for (const [k, s] of who) sketches.set(k, s);
    for (const { v, user } of touched) {
      visits.set(`v/${v.id}`, v);
      users.set(`u/${user.id}`, user);
      running.set(v.id, Date.now());
    }
    // Counts already in memory follow, so the dashboard does not have to read them again.
    for (const [k, n, ms] of adding) {
      const daily = k[0] === 'd', cut = daily ? 11 : k.indexOf('|', k.indexOf('|') + 1) + 1;
      const counts = daily ? days.get(k.slice(2, 10)) : heats.get(k.slice(0, cut));
      if (!counts) continue;
      const t = counts.get(k.slice(cut));
      if (t) {
        t[0] += n;
        t[1] += ms;
      } else counts.set(k.slice(cut), [n, ms]);
    }
    changes++;
    return fresh;
  }

  /** Replaces the layout inside screen_tree events by its key, and saves layouts never seen before. */
  async function learnLooks(touched, put) {
    const today = Math.floor(Date.now() / DAY), need = new Set(), changed = new Set();
    for (const { events } of touched) {
      for (const e of events) if (e.tree_hash) need.add((e.look = `${pages.read(e.screen_id ?? '/').key}|${e.tree_hash}`));
    }
    const known = await load(looks, [...need], () => undefined);
    const unknown = [...need].filter((k) => !known.get(k)), found = unknown.length ? await db.get(unknown.map((k) => `l/${k}`)) : new Map();
    for (const k of unknown) if (found.has(`l/${k}`)) known.set(k, await readLook(k, found.get(`l/${k}`)));

    for (const t of touched) {
      for (const e of t.events) {
        if (e.type === 'screen_tree') {
          const page = beforeBar(e.look), scroll = {};
          const nodes = e.nodes.map(({ sx, sy, ...n }) => {
            if (sx || sy) scroll[n.id] = [sx ?? 0, sy ?? 0];
            return n;
          });
          e.wide = e.viewport.w >= 600;
          const name = `k/${page}|${e.wide ? 'wide' : 'phone'}`, list = lists.get(name) ?? [];
          let look = known.get(e.look), base = false;
          if (!look) {
            const raw = text({ v: e.viewport, n: nodes }), plain = deflateRawSync(raw, { level: 6 });
            let best = ['', plain];
            for (const b of list.filter((l) => l.base).slice(-3)) {
              const from = known.get(`${page}|${b.h}`) ?? (await lookOf(`${page}|${b.h}`)), diff = from && deflateRawSync(raw, { level: 6, dictionary: tail(from.raw) });
              if (diff && diff.length < best[1].length) best = [b.h, diff];
            }
            // Very different from all before: others may be stored as a difference to this one.
            base = best[1].length > plain.length * 0.5 && list.filter((l) => l.base).length < 12;
            put.set(`l/${e.look}`, base ? lookBytes('', plain, today) : lookBytes(...best, today));
            look = asLook(raw, today);
            known.set(e.look, look);
          } else if (look.day < today - 5) {
            look.day = today; // still in use: keeps it from being tidied away
            const b = Buffer.from(found.get(`l/${e.look}`) ?? (await db.get([`l/${e.look}`])).get(`l/${e.look}`));
            b.writeUInt16LE(today, 1);
            put.set(`l/${e.look}`, b);
          }
          const entry = list.find((l) => l.h === e.tree_hash);
          if (entry) {
            entry.n++;
            entry.t = today;
            if (entry.n % 20 === 0) changed.add(name); // a rough count is enough to pick the usual layout
          } else {
            list.push({ h: e.tree_hash, n: 1, c: nodes.length, t: today, ...(base && { base: 1 }) });
            if (list.length > 40) {
              // Drop the least used of the older ones, never one that others differ from.
              const drop = list.slice(0, -10).filter((l) => !l.base).sort((a, b) => a.n - b.n)[0];
              if (drop) list.splice(list.indexOf(drop), 1);
            }
            lists.set(name, list);
            changed.add(name);
          }
          if (Object.keys(scroll).length) e.scroll = scroll;
          delete e.nodes;
          delete e.viewport;
        }
        if (e.look && known.get(e.look)) t.looks.set(e.look, known.get(e.look));
        delete e.tree_hash;
      }
    }
    for (const [k, look] of known) if (look) looks.set(k, look);
    for (const name of changed) put.set(name, text(lists.get(name)));
  }

  // ── finished visits go to cold storage ──
  let packing = null;
  /** Packs visits that had no upload for `quiet` ms. Returns how many. */
  function finish(quiet = idle) {
    packing ??= packAll(quiet).finally(() => {
      packing = null;
    });
    return packing;
  }
  async function packAll(quiet) {
    const over = [...running].filter(([, t]) => Date.now() - t >= quiet);
    for (const group of chunks(over, 100)) {
      const made = [];
      let at = 0;
      for (const [sid] of group) {
        const raw = await db.docs(...under(`w/${sid}|`)), events = raw.flatMap(([, b]) => unpack(b)), known = new Map();
        for (const e of events) {
          if (e.look && !known.has(e.look)) known.set(e.look, await lookOf(e.look));
          if (e.look && !known.get(e.look)) delete e.look;
        }
        const block = events.length ? await toCold(events, known) : Buffer.alloc(0);
        made.push({ sid, raw: raw.map(([k]) => k), block, at });
        at += block.length;
      }
      const name = `c/${dayOf(Date.now())}|${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
      // Cold first: if this stops halfway, the visits are simply packed again.
      if (at) await cold.commit({ put: [[name, Buffer.concat(made.map((m) => m.block))]] });
      await inTurn(async () => {
        const vs = await load(visits, group.map(([sid]) => `v/${sid}`), (_, b) => read(b)), put = [];
        for (const m of made) {
          const v = vs.get(`v/${m.sid}`);
          if (!v || !m.block.length) continue;
          v.cold.push([name, m.at, m.block.length]);
          put.push([`v/${m.sid}`, text(v)]);
        }
        await db.commit({ put, del: made.flatMap((m) => m.raw) });
        for (const [sid, t] of group) if (running.get(sid) === t) running.delete(sid);
      }).catch((e) => {
        forget();
        throw e;
      });
    }
    return over.length;
  }

  /**
   * Erases one user: their record, every visit, and every exact tap in cold storage. Daily counts
   * stay, but the user lists behind them get a random number in place of this user's, so the totals
   * do not move and nothing leads back to the person. Returns how many visits went, or null if unknown.
   */
  async function erase(anon) {
    while (packing) await packing.catch(() => {}); // a visit being packed now would leave a copy behind
    const job = inTurn(() => eraseNow(anon)).catch((e) => {
      forget();
      throw e;
    });
    packing = job.then(() => 0, () => 0).finally(() => {
      packing = null;
    });
    return job;
  }
  async function eraseNow(anon) {
    const key = `u/${anon}`, user = read((await db.get([key])).get(key));
    if (!user) return null;
    const mine = [];
    const keep = (rows) => { for (const [, b] of rows) { const v = read(b); if (v.u === anon) mine.push(v) } };
    if (user.visits <= user.sids.length) keep(await db.get(user.sids.map((s) => `v/${s}`)));
    else {
      // The record lists only the latest visits: look through all of them.
      let [from, to] = under('v/');
      for (;;) {
        const some = await db.docs(from, to, { limit: 1000 });
        keep(some);
        if (some.length < 1000) break;
        from = `${some.at(-1)[0]}!`;
      }
    }
    // Cold blocks hold many visits: this user's part is overwritten, the rest stays where it is.
    const parts = new Map();
    for (const v of mine) for (const [name, at, size] of v.cold) parts.set(name, [...(parts.get(name) ?? []), [at, size]]);
    for (const [name, ranges] of parts) {
      const found = (await cold.get([name])).get(name);
      blocks.delete(name);
      if (!found) continue;
      const b = Buffer.from(found);
      for (const [at, size] of ranges) b.fill(0, at, at + size);
      await cold.commit({ put: [[name, b]] });
      blocks.delete(name);
    }
    const was = userHash(anon), now = randomHash();
    let [from, to] = [`s/${dayOf(user.first)}|`, under(`s/${dayOf(user.last)}|`)[1]];
    for (;;) {
      const some = await db.docs(from, to, { limit: 500 }), put = [];
      for (const [k, b] of some) {
        const s = Sketch.from(b);
        if (s.swap(was, now)) put.push([k, s.bytes()]);
        sketches.delete(k);
      }
      if (put.length) await db.commit({ put });
      if (some.length < 500) break;
      from = `${some.at(-1)[0]}!`;
    }
    // The record goes last: if anything above fails, asking again finishes the job.
    const del = [];
    for (const v of mine) {
      del.push(`v/${v.id}`, `t/${stamp(v.a)}|${v.id}`);
      for (const [w] of await db.docs(...under(`w/${v.id}|`))) del.push(w);
    }
    await db.commit({ del: [...del, key] });
    for (const v of mine) {
      visits.delete(`v/${v.id}`);
      running.delete(v.id);
    }
    users.delete(key);
    answers.clear();
    changes++;
    return mine.length;
  }

  /** Removes single visits older than keepDays and daily counts older than countDays. */
  async function tidy(now = Date.now()) {
    const cut = now - keepDays * DAY, countsFrom = dayOf(now - countDays * DAY);
    let removed = 0;
    for (;;) {
      const some = (await db.docs('t/', `t/${stamp(cut)}`, { limit: 1000 })).map(([k]) => k);
      if (!some.length) break;
      await inTurn(async () => {
        const del = [...some];
        for (const k of some) {
          const sid = k.slice(17);
          del.push(`v/${sid}`);
          visits.delete(`v/${sid}`);
          if (running.delete(sid)) for (const [w] of await db.docs(...under(`w/${sid}|`))) del.push(w);
        }
        await db.commit({ del });
      });
      removed += some.length;
    }
    await cold.dropDocs('c/', `c/${dayOf(cut)}`);
    await inTurn(async () => {
      await db.dropTallies('d/', `d/${countsFrom}`);
      await db.dropDocs('s/', `s/${countsFrom}`);
      await db.dropZeros();
      for (const c of [days, heats, answers]) c.clear();
    });
    // Layouts no remaining visit can refer to.
    const inUse = new Set([...lists].flatMap(([k, l]) => l.map((x) => `l/${beforeBar(k).slice(2)}|${x.h}`))), oldest = Math.floor(cut / DAY) - 7;
    let [from, to] = under('l/');
    for (;;) {
      const some = await db.docs(from, to, { limit: 500 }), del = some.filter(([k, b]) => b.readUInt16LE(1) < oldest && !inUse.has(k)).map(([k]) => k);
      if (del.length) await db.commit({ del });
      if (some.length < 500) break;
      from = `${some.at(-1)[0]}!`; // "!" sorts right behind the key itself
    }
    return removed;
  }

  // ── questions ──
  /** An answer is used again until something new arrives, and for at least 20 times as long as it took to make,
   *  so a busy dashboard cannot keep the database busy. */
  async function answer(key, make) {
    const had = answers.get(key);
    if (had && (had.changes === changes || Date.now() < had.until)) return had.value;
    const start = Date.now(), now = { changes, until: Infinity, value: make() };
    answers.set(key, now);
    try {
      return await now.value;
    } catch (e) {
      answers.delete(key);
      throw e;
    } finally {
      now.until = rest && Date.now() + Math.max(rest, (Date.now() - start) * 20);
    }
  }
  const lastDays = (n, until = Date.now()) => Array.from({ length: n }, (_, i) => dayOf(until - (n - 1 - i) * DAY));
  const dayCounts = (list) => inTurn(async () => {
    const missing = list.filter((d) => !days.has(d));
    if (missing.length) {
      const got = new Map(missing.map((d) => [d, new Map()]));
      for (const [k, n, ms] of await db.tallies(`d/${missing[0]}/`, under(`d/${missing.at(-1)}/`)[1])) got.get(k.slice(2, 10))?.set(k.slice(11), [n, ms]);
      for (const [d, m] of got) days.set(d, m);
    }
    return list.map((d) => [d, days.get(d)]);
  });
  /** Different users over all these days by what: "all", "p|<page>", "i|<what>|<value>"; and per day. */
  async function usersOf(list) {
    const all = new Map(), perDay = new Map();
    for (const [k, b] of await db.docs(`s/${list[0]}|`, under(`s/${list.at(-1)}|`)[1])) {
      const what = k.slice(11), names = [what], s = Sketch.from(b);
      if (what === 'all') perDay.set(k.slice(2, 10), s.size);
      else if (what.startsWith('p|')) {
        const { name, items } = pages.show(what.slice(2));
        names[0] = `p|${name}`;
        for (const [item, value] of items) names.push(`i|${item}|${value}`);
      }
      for (const name of names) all.set(name, (all.get(name) ?? new Sketch()).join(s));
    }
    return { of: (k) => all.get(k)?.size ?? 0, perDay };
  }

  /** Everything about the last n days. all: without leaving out rarely used items and buttons, for downloads. */
  const report = (n, all = false) => answer(`report ${n} ${all} ${dayOf(Date.now())}`, async () => {
    const listed = all ? Infinity : 300;
    const list = lastDays(n), counts = await dayCounts(list), before = await dayCounts(lastDays(n, Date.now() - n * DAY)), users = await usersOf(list);
    const name = (k) => pages.show(k).name;
    const byPage = new Map(), byItem = new Map(), moves = new Map(), exits = new Map(), paths = new Map(), taps = new Map(), os = new Map(), custom = new Map(), errors = new Map();
    const bump = (map, k, c) => map.set(k, (map.get(k) ?? 0) + c);
    const page = (k) => {
      const at = name(k);
      let p = byPage.get(at);
      if (!p) byPage.set(at, (p = { views: 0, ms: 0, opened: 0, first: 0, left: 0, taps: 0, screens: new Set() }));
      p.screens.add(k);
      return p;
    };
    const item = (what, value) => {
      if (!byItem.has(what)) byItem.set(what, new Map());
      const of = byItem.get(what);
      if (!of.has(value)) of.set(value, { viewed: 0, ms: 0, events: {} });
      return of.get(value);
    };
    const totals = { visits: 0, ms: 0, fresh: 0, taps: 0, users: users.of('all') }, series = [];
    for (const [day, m] of counts) {
      const [visits, ms] = m.get('visits') ?? [0, 0], today = { day, visits, users: users.perDay.get(day) ?? 0, fresh: m.get('new')?.[0] ?? 0, ms, taps: 0 };
      series.push(today);
      for (const [k, [c, ms]] of m) {
        const [kind, a, b, d] = k.split('|');
        if (kind === 'visits') {
          totals.visits += c;
          totals.ms += ms;
        } else if (kind === 'new') totals.fresh += c;
        else if (kind === 'p') {
          const p = page(a);
          p.views += c;
          p.ms += ms;
          for (const [what, value] of pages.show(a).items) {
            const i = item(what, value);
            i.viewed += c;
            i.ms += ms;
          }
        } else if (kind === 'i') {
          const i = item(a, d);
          if (b === 'viewed') {
            i.viewed += c;
            i.ms += ms;
          } else i.events[b] = (i.events[b] ?? 0) + c;
        } else if (kind === 'm') {
          const p = page(d);
          p.opened += c;
          if (a === '1') p.first += c;
          bump(moves, `${a}|${b && name(b)}|${name(d)}`, c);
        } else if (kind === 'x') {
          page(b).left += c;
          bump(exits, `${a}|${name(b)}`, c);
        } else if (kind === 'w') bump(paths, a.split('>').map(name).filter((x, i, l) => x !== l[i - 1]).join('>'), c);
        else if (kind === 't') {
          page(a).taps += c;
          totals.taps += c;
          today.taps += c;
          bump(taps, `${name(a)}|${b}`, c);
        } else if (kind === 'o') bump(os, a, c);
        else if (kind === 'c') bump(custom, a, c);
        else if (kind === 'r') bump(errors, a, c);
      }
    }
    const was = { visits: 0, ms: 0 };
    for (const [, m] of before) {
      was.visits += m.get('visits')?.[0] ?? 0;
      was.ms += m.get('visits')?.[1] ?? 0;
    }
    const top = (map, max) => [...map].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]).slice(0, max).map(([k, c]) => [...k.split('|'), c]);
    const doneWith = (i) => Object.values(i.events).reduce((x, y) => x + y, 0);
    return {
      days: n, totals, before: was, series, steps: STEPS, pathLength: PATH,
      pages: [...byPage].filter(([, p]) => p.views > 0 || p.opened > 0).map(([k, p]) => ({ name: k, users: users.of(`p|${k}`), ...p, screens: [...p.screens] })).sort((a, b) => b.views - a.views),
      items: Object.fromEntries([...byItem].map(([what, of]) => [what, {
        label: settings.items[what]?.name ?? null, hidden: settings.items[what]?.hidden ?? false, total: of.size,
        rows: [...of].map(([value, i]) => ({ value, users: users.of(`i|${what}|${value}`), ...i })).sort((a, b) => b.viewed - a.viewed || doneWith(b) - doneWith(a)).slice(0, listed),
      }])),
      moves: top(moves, 20_000).map(([step, from, to, c]) => ({ step: Number(step), from: from || null, to, n: c })),
      left: top(exits, 20_000).map(([step, p, c]) => ({ step: Number(step), page: p, n: c })),
      paths: top(paths, 40).map(([p, c]) => ({ pages: p.split('>'), n: c })),
      taps: top(taps, listed).map(([p, target, c]) => ({ page: p, target, n: c })),
      platforms: top(os, 10), events: top(custom, 50), errors: top(errors, 50),
    };
  });

  /** How fast and how reliable the app was in the last n days. Only from users who allowed diagnostics. */
  const performance = (n) => answer(`performance ${n} ${dayOf(Date.now())}`, async () => {
    const starts = { cold: new Map(), warm: new Map() }, requests = new Map(), frames = new Map(), errors = new Map();
    const bump = (map, k, c) => map.set(k, (map.get(k) ?? 0) + c);
    for (const [, m] of await dayCounts(lastDays(n))) {
      for (const [k, [c]] of m) {
        const [kind, a, b, d, status, bucket] = k.split('|');
        if (kind === 'a') bump(starts[a], Number(b), c);
        else if (kind === 'q') {
          const id = `${a}|${b}|${d}`;
          if (!requests.has(id)) requests.set(id, { method: a, host: b, route: d, n: 0, failed: 0, refused: 0, times: new Map() });
          const r = requests.get(id);
          r.n += c;
          if (status === '0' || status === '5') r.failed += c;
          if (status === '4') r.refused += c;
          bump(r.times, Number(bucket), c);
        } else if (kind === 'f') {
          const page = pages.show(a).name;
          if (!frames.has(page)) frames.set(page, { page, all: 0, slow: 0, frozen: 0 });
          frames.get(page)[b] += c;
        } else if (kind === 'r') bump(errors, a, c);
      }
    }
    const times = (map) => {
      const sorted = [...map].sort((x, y) => x[0] - y[0]), n = sorted.reduce((s, [, c]) => s + c, 0);
      const part = (p) => {
        let left = Math.ceil(n * p);
        for (const [b, c] of sorted) if ((left -= c) <= 0) return bucketMs(b);
        return null;
      };
      return { n, half: part(0.5), slowest: part(0.95) };
    };
    return {
      days: n, starts: { cold: times(starts.cold), warm: times(starts.warm) },
      requests: [...requests.values()].map(({ times: t, ...r }) => ({ ...r, ...times(t) })).sort((a, b) => b.n - a.n).slice(0, 200),
      frames: [...frames.values()].filter((f) => f.all > 0).sort((a, b) => b.slow / b.all - a.slow / a.all).slice(0, 100),
      errors: [...errors].sort((a, b) => b[1] - a[1]).slice(0, 50).map(([type, c]) => ({ type, n: c })),
    };
  });

  /**
   * How many visits did these steps in this order, with anything in between, within one visit.
   * steps: [{ kind: 'page' | 'event', name }]. Read from single visits, so only as far back as those are kept.
   */
  const funnel = (n, steps) => answer(`funnel ${n} ${dayOf(Date.now())} ${JSON.stringify(steps)}`, async () => {
    const days = Math.min(n, keepDays), from = `t/${stamp(Date.parse(new Date(Date.now() - (days - 1) * DAY).toISOString().slice(0, 10)))}`;
    const reached = steps.map(() => ({ visits: 0, users: new Set(), ended: new Map() })), names = new Map();
    const name = (k) => names.get(k) ?? (names.set(k, pages.show(k).name), names.get(k));
    let to = under('t/')[1], seen = 0, more = true;
    while (more && seen < FUNNEL_VISITS) {
      const some = (await db.docs(from, to, { desc: true, limit: Math.min(1000, FUNNEL_VISITS - seen) })).map(([k]) => k);
      for (const v of await storedVisits(some.map((k) => k.slice(17)))) {
        let step = 0, said = 0, last = null;
        const did = (kind, what) => { if (steps[step]?.kind === kind && steps[step].name === what) step++ };
        for (let i = 0; i <= v.path.length; i++) {
          if (i) {
            const page = name(v.path[i - 1]);
            if (page !== last) did('page', (last = page));
          }
          for (; v.says?.[said]?.[0] === i; said++) did('event', v.says[said][1]);
        }
        for (let i = 0; i < step; i++) {
          reached[i].visits++;
          reached[i].users.add(v.u);
        }
        if (step && step < steps.length && v.page) {
          const { ended } = reached[step - 1], page = name(v.page);
          ended.set(page, (ended.get(page) ?? 0) + 1);
        }
      }
      seen += some.length;
      more = some.length === 1000;
      to = some.at(-1);
      await new Promise(setImmediate); // lets uploads in between
    }
    return {
      days, visits: seen, cut: more && seen >= FUNNEL_VISITS,
      steps: steps.map((s, i) => ({ ...s, visits: reached[i].visits, users: reached[i].users.size, ended: [...reached[i].ended].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([page, c]) => ({ page, n: c })) })),
    };
  });

  /** "<page>|<device>" of every screen that goes by this name. */
  const screensOf = (name, device) => [...lists.keys()].map((k) => k.slice(2)).filter((k) => k.endsWith(`|${device}`) && pages.show(beforeBar(k)).name === name);
  /** Layouts of a page. The first is the one to draw: full, and seen often. */
  async function drawings(name, device) {
    const all = screensOf(name, device).flatMap((k) => lists.get(`k/${k}`).map((l) => ({ ...l, key: `${beforeBar(k)}|${l.h}` })));
    const most = all.reduce((m, l) => Math.max(m, l.c), 0), out = [];
    all.sort((a, b) => (b.c >= most * 0.6) - (a.c >= most * 0.6) || b.n - a.n);
    for (const l of all.slice(0, 24)) {
      const look = await lookOf(l.key);
      if (look) out.push(look);
    }
    return out;
  }
  const spotCounts = (kind, screen) => inTurn(async () => {
    const k = `${kind}/${screen}|`;
    if (!heats.has(k)) heats.set(k, new Map((await db.tallies(...under(k))).map(([x, n, ms]) => [x.slice(k.length), [n, ms]])));
    return heats.get(k);
  });
  /** Taps of all users on a page together, on one drawing of it. */
  const heat = (name, device) => answer(`heat ${device} ${name}`, async () => {
    const reach = new Map(), taps = new Map();
    for (const screen of screensOf(name, device)) {
      for (const [k, [n]] of await spotCounts('h', screen)) taps.set(k, (taps.get(k) ?? 0) + n);
      for (const [k, [n]] of await spotCounts('y', screen)) reach.set(Number(k) * STRETCH, (reach.get(Number(k) * STRETCH) ?? 0) + n);
    }
    return { ...place(await drawings(name, device), taps), reach: [...reach].filter(([, n]) => n > 0).sort((a, b) => a[0] - b[0]) };
  });

  async function eventsOf(v) {
    const out = [];
    for (const [name, at, size] of v.cold) {
      if (!blocks.has(name)) blocks.set(name, (await cold.get([name])).get(name));
      const b = blocks.get(name);
      if (b) out.push(...(await fromCold(b.subarray(at, at + size), lookOf)));
    }
    for (const [, b] of await db.docs(...under(`w/${v.id}|`))) out.push(...unpack(b));
    return out.sort((a, b) => a.ts - b.ts); // stable: what happened at the same moment stays in order
  }
  // Readers never put visits into the cache: an older copy must not replace one that is being counted.
  const storedVisits = async (sids) => {
    const found = await load(visits, sids.map((s) => `v/${s}`), (_, b) => read(b));
    return sids.map((s) => found.get(`v/${s}`)).filter(Boolean);
  };
  const latestIds = async (limit, before) => (await db.docs('t/', before ? `t/${stamp(before)}` : under('t/')[1], { desc: true, limit })).map(([k]) => k.slice(17));
  const nameOf = (screen) => pages.show(pages.read(screen).key).name;

  /** Every single tap of the latest visits to a page, to the pixel, from cold storage. */
  const exact = (name, device, limit = 5000) => answer(`exact ${device} ${name}`, async () => {
    const taps = [];
    let from = 0;
    for (const v of await storedVisits(await latestIds(1500))) {
      if (v.dev !== device || !v.path.some((p) => pages.show(p).name === name)) continue;
      from++;
      for (const e of await eventsOf(v)) if (e.type === 'tap' && e.node && e.nx !== undefined && e.screen_id && nameOf(e.screen_id) === name) taps.push(e);
      if (taps.length >= limit || from >= 400) break;
    }
    return { visits: from, points: placeExact(await drawings(name, device), taps.slice(0, limit)) };
  });

  const brief = (v) => ({
    id: v.id, user: v.u, start: v.a, end: v.z, ms: v.ms, events: v.n, taps: v.taps, platform: v.o, version: v.v,
    path: v.path.map((p) => pages.show(p).name).filter((x, i, l) => x !== l[i - 1]), more: Math.max(0, v.step - v.path.length),
  });

  return {
    accept, finish, tidy, erase, report, performance, funnel, heat, exact,
    /** Latest visits, newest first. before: continue from this start time. */
    latest: async (limit = 50, before = null) => (await storedVisits(await latestIds(limit, before))).map(brief),
    async user(anon) {
      const u = read((await db.get([`u/${anon}`])).get(`u/${anon}`));
      return u ? { id: anon, first: u.first, last: u.last, visits: u.visits, ms: u.ms, platform: u.os, list: (await storedVisits(u.sids)).map(brief) } : null;
    },
    /** One visit with every step, and the layouts needed to draw it. */
    async visit(sid) {
      const v = read((await db.get([`v/${sid}`])).get(`v/${sid}`));
      if (!v) return null;
      const list = await eventsOf(v), trees = {};
      for (const e of list) {
        if (e.look && !trees[e.look]) {
          const l = await lookOf(e.look);
          if (l) trees[e.look] = { viewport: l.viewport, nodes: l.nodes };
        }
        if (e.screen_id) e.page = nameOf(e.screen_id);
      }
      return { ...brief(v), list, trees };
    },
    devices: (name) => ['phone', 'wide'].filter((d) => screensOf(name, d).length),
    get changes() {
      return changes;
    },
    size: async () => ({ kind: db.kind, coldKind: cold.kind, bytes: await db.bytes(), coldBytes: cold === db ? null : await cold.bytes() }),
    settings: () => settings,
    /** rules: names for pages (pages.mjs). items: { product_id: { name: 'Products', hidden: false } } */
    saveSettings: ({ rules, items }) => inTurn(async () => {
      const next = { rules: rules ? checkRules(rules) : settings.rules, items: { ...settings.items } };
      for (const [k, v] of Object.entries(items ?? {})) {
        if (/^[a-z][a-z0-9_]{0,39}$/.test(k)) next.items[k] = { ...(v?.name && { name: String(v.name).trim().slice(0, 60) }), ...(v?.hidden && { hidden: true }) };
      }
      await db.commit({ put: [['cfg', text(next)]] });
      Object.assign(settings, next);
      pages.set(next.rules);
      answers.clear();
      return settings;
    }),
    async close() {
      await packing?.catch(() => {});
      await turn;
      await db.close();
      if (cold !== db) await cold.close();
    },
  };
}
