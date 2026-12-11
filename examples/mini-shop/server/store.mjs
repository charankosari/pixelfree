// Compact storage for pixelfree events.
//
//   packs   what running visits did, step by step: one small row per upload.
//   archive finished visits, packed tightly (lean.mjs) and placed one after another in large
//           blocks, because Postgres wastes space on many small ones. Deleted after KEEP_DAYS.
//   late    the last bit of a visit, sent the next time the app was opened.
//   used    per user, how often and how long each page, product, button or action was used.
//           Grows with users, not with time.
//   heat    taps counted per spot of a page. Grows with the app's pages.
//   looks   each distinct page look, stored once (protocol §4e).
//   names   every id once; other tables hold a small number instead of the text.
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompressSync, constants } from 'node:zlib';
import pg from 'pg';
import { fromLean, toLean } from './lean.mjs';

export const SCREEN = 1, TAP = 2, EVENT = 3, PRODUCT = 4, ERROR = 5; // used.kind

/** A pause longer than this is not counted as time spent (the user walked away). */
const MAX_PAUSE = 5 * 60_000;
/** Taps on one element are counted in a GRID x GRID raster. */
export const GRID = 64;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS names (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS users (
    id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    anon       uuid NOT NULL UNIQUE,
    first_seen timestamptz NOT NULL,
    last       timestamptz NOT NULL,
    ms         bigint NOT NULL DEFAULT 0,
    events     bigint NOT NULL DEFAULT 0,
    visits     int NOT NULL DEFAULT 0,
    platform   int NOT NULL REFERENCES names
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id       int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sid      uuid NOT NULL UNIQUE,
    user_id  int NOT NULL REFERENCES users,
    started  timestamptz NOT NULL,
    last     timestamptz NOT NULL,
    ms       bigint NOT NULL DEFAULT 0,        -- time the app was really in use
    events   int NOT NULL DEFAULT 0,
    platform int NOT NULL REFERENCES names,
    version  int NOT NULL REFERENCES names,
    at       jsonb,                            -- where the user was when the last upload ended
    seen     int4multirange NOT NULL DEFAULT '{}', -- event numbers already stored, so a retry never counts twice
    touched  timestamptz,                      -- last upload; empty once archived
    block    int,                              -- where in the archive the visit is
    start    int,
    size     int
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
  CREATE INDEX IF NOT EXISTS sessions_open ON sessions (touched) WHERE touched IS NOT NULL;
  CREATE TABLE IF NOT EXISTS used (
    user_id    int NOT NULL REFERENCES users ON DELETE CASCADE,
    name_id    int NOT NULL REFERENCES names,
    ms         bigint NOT NULL,
    n          int NOT NULL,
    visits     int NOT NULL,                   -- visits it was used in
    kind       smallint NOT NULL,
    PRIMARY KEY (user_id, kind, name_id)
  );
  CREATE TABLE IF NOT EXISTS looks (
    id        int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    screen_id int NOT NULL REFERENCES names,
    hash      text NOT NULL,
    w         real NOT NULL,
    h         real NOT NULL,
    nodes     bytea NOT NULL,
    last_seen date NOT NULL DEFAULT current_date,
    UNIQUE (screen_id, hash)
  );
  ALTER TABLE looks ALTER COLUMN nodes SET STORAGE EXTERNAL;
  CREATE TABLE IF NOT EXISTS heat (
    look_id   int NOT NULL REFERENCES looks ON DELETE CASCADE,
    target_id int NOT NULL REFERENCES names,
    n         int NOT NULL,
    node      smallint NOT NULL,
    cell      smallint NOT NULL,
    PRIMARY KEY (look_id, node, cell, target_id)
  );
  CREATE TABLE IF NOT EXISTS packs (
    session_id int NOT NULL REFERENCES sessions ON DELETE CASCADE,
    first_seq  int NOT NULL,
    data       bytea NOT NULL,
    PRIMARY KEY (session_id, first_seq)
  );
  ALTER TABLE packs ALTER COLUMN data SET STORAGE EXTERNAL;
  -- The end of a visit that arrived after the visit was archived.
  CREATE TABLE IF NOT EXISTS late (session_id int NOT NULL REFERENCES sessions ON DELETE CASCADE, data bytea NOT NULL);
  CREATE INDEX IF NOT EXISTS late_session ON late (session_id);
  CREATE TABLE IF NOT EXISTS archive (
    id    int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    until timestamptz NOT NULL, -- end of the latest visit inside
    data  bytea NOT NULL
  );
  ALTER TABLE archive ALTER COLUMN data SET STORAGE EXTERNAL; -- lets Postgres read just one visit of a block
`;

// ── packing: drop what can be derived, then compress ──
const brotli = promisify(brotliCompress);
const squeeze = (value) => {
  const text = Buffer.from(JSON.stringify(value));
  return brotli(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_SIZE_HINT]: text.length } });
};
const unsqueeze = (buf) => JSON.parse(brotliDecompressSync(buf).toString('utf8'));
/** Unnamed spots are one thing in the counters; where exactly they were tapped is in heat. */
const targetOf = (e) => (e.target_id.startsWith('auto:') ? 'auto:' : e.target_id);
/** Raster position of a tap. Small parts get a coarser raster, so every spot is about 8 px. */
const spot = (v, px) => {
  const step = Math.min(GRID, Math.max(1, Math.ceil((GRID * 8) / px)));
  return Math.min(GRID - 1, Math.floor((Math.min(0.9999, Math.max(0, v)) * GRID) / step) * step + (step >> 1));
};

/**
 * Events as columns: one list per field, so equal values sit together and compress to almost
 * nothing. Random event ids and the session id are not kept; numbers are stored as steps.
 */
export function pack(events) {
  const cols = {};
  let ts = 0, seq = 0;
  events.forEach((e, i) => {
    const row = { ...e, ts: e.ts - ts, seq: e.seq - seq };
    ts = e.ts;
    seq = e.seq;
    delete row.id;
    delete row.session_id;
    if (row.purpose === 'analytics') delete row.purpose;
    for (const k of ['x', 'y', 'nx', 'ny']) if (row[k] !== undefined) row[k] = Math.round(row[k] * 1000);
    if (row.max_offset_y !== undefined) row.max_offset_y = Math.round(row.max_offset_y);
    if (row.samples) {
      let p = [0, 0, 0];
      row.samples = row.samples.flatMap((s) => {
        const now = [s[0], Math.round(s[1]), Math.round(s[2])], d = now.map((v, j) => v - p[j]);
        p = now;
        return d;
      });
    }
    for (const k in row) (cols[k] ??= new Array(i).fill(null))[i] = row[k];
    for (const k in cols) cols[k][i] ??= null;
  });
  return cols;
}

export function unpack(cols) {
  let ts = 0, seq = 0;
  return cols.type.map((_, i) => {
    const e = {};
    for (const k in cols) if (cols[k][i] !== null) e[k] = cols[k][i];
    e.ts = ts += e.ts;
    e.seq = seq += e.seq;
    e.purpose ??= 'analytics';
    for (const k of ['x', 'y', 'nx', 'ny']) if (e[k] !== undefined) e[k] /= 1000;
    if (e.samples) {
      const p = [0, 0, 0], list = [];
      for (let j = 0; j < e.samples.length; j += 3) list.push([0, 1, 2].map((a) => (p[a] += e.samples[j + a])));
      e.samples = list;
    }
    return e;
  });
}

/** Adds up time and counts over a run of events, continuing from where the last upload ended. */
export function follow(events, start) {
  const at = { screen: null, product: null, since: null, productAt: 0, ...start };
  const used = new Map(); // "kind|name" → [n, ms]
  const add = (kind, name, n, ms) => {
    const u = used.get(`${kind}|${name}`) ?? [0, 0];
    used.set(`${kind}|${name}`, [u[0] + n, u[1] + ms]);
  };
  let total = 0;
  for (const e of events) {
    if (at.since !== null && e.ts > at.since) {
      const ms = Math.min(MAX_PAUSE, e.ts - at.since);
      total += ms;
      if (at.screen) add(SCREEN, at.screen, 0, ms);
      if (at.product) add(PRODUCT, at.product, 0, ms);
    }
    // A scroll is dated from when it began, so time never moves backwards.
    at.since = e.type === 'app_background' ? null : Math.max(e.ts, at.since ?? 0);
    if (e.type === 'screen_view') {
      add(SCREEN, e.screen_id, 1, 0);
      at.screen = e.screen_id;
      // The page may announce its product just before its own screen_view arrives.
      if (e.ts - at.productAt > 1000) at.product = null;
    } else if (e.type === 'tap') add(TAP, targetOf(e), 1, 0);
    else if (e.type === 'error_summary') add(ERROR, e.error_type, 1, 0);
    else if (e.type === 'custom') {
      const product = e.props?.product_id;
      if (e.name === 'product_viewed' && product !== undefined) {
        add(PRODUCT, String(product), 1, 0);
        at.product = String(product);
        at.productAt = e.ts;
      } else add(EVENT, e.name, 1, 0);
    }
  }
  return { at, used, ms: total };
}

export async function openStore(connectionString, { keepDays = 30 } = {}) {
  const db = new pg.Pool({ connectionString, max: 5 });
  db.on('error', (e) => console.error('db:', e.message));
  await db.query(SCHEMA);
  const q = async (sql, params, on = db) => (await on.query(sql, params)).rows;

  /** Text → number for each name. Writes only names not seen before. */
  async function nameIds(on, texts) {
    const list = [...new Set(texts)].sort(); // sorted: two uploads never wait for each other in a circle
    const find = async () => new Map((await q('SELECT id, name FROM names WHERE name = ANY($1)', [list], on)).map((r) => [r.name, r.id]));
    let ids = await find();
    const fresh = list.filter((t) => !ids.has(t));
    if (fresh.length) {
      await on.query('INSERT INTO names (name) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [fresh]);
      ids = await find();
    }
    return ids;
  }

  /** The parts of a look, remembered because every tap needs them. */
  const known = new Map();
  async function partsOf(look, on = db) {
    if (!known.has(look)) {
      const [row] = await q('SELECT nodes FROM looks WHERE id=$1', [look], on);
      if (!row) return undefined;
      const nodes = unsqueeze(row.nodes);
      if (known.size > 300) known.delete(known.keys().next().value);
      known.set(look, { ids: nodes.map((n) => n.id), index: new Map(nodes.map((n, i) => [n.id, i])), sizes: nodes.map((n) => [n.w, n.h]) });
    }
    return known.get(look);
  }

  async function storeSession(on, batch, sid, events) {
    const times = events.map((e) => e.ts);
    const first = new Date(Math.min(...times)), last = new Date(Math.max(...times));
    let [user] = await q('SELECT id FROM users WHERE anon=$1', [batch.anon_id], on);
    const meta = await nameIds(on, [batch.device.platform, batch.app.version]);
    const platform = meta.get(batch.device.platform);
    if (!user) [user] = await q('INSERT INTO users (anon,first_seen,last,platform) VALUES ($1,$2,$3,$4) ON CONFLICT (anon) DO UPDATE SET anon=EXCLUDED.anon RETURNING id', [batch.anon_id, first, last, platform], on);
    const exists = (await q('SELECT 1 FROM sessions WHERE sid=$1', [sid], on)).length;
    if (!exists) {
      await on.query('INSERT INTO sessions (sid,user_id,started,last,platform,version) VALUES ($1,$2,$3,$3,$4,$5) ON CONFLICT (sid) DO NOTHING',
        [sid, user.id, first, platform, meta.get(batch.app.version)]);
    }
    // Locks the visit, so two copies of one upload cannot both be counted.
    const [s] = await q(`SELECT id, user_id, at, events=0 is_new, (SELECT json_agg(json_build_array(lower(r), upper(r))) FROM unnest(seen) r) seen FROM sessions WHERE sid=$1 FOR UPDATE`, [sid], on);
    const had = (seq) => s.seen?.some(([from, to]) => seq >= from && seq < to);
    const taken = new Set();
    const fresh = events.filter((e) => !had(e.seq) && !taken.has(e.seq) && taken.add(e.seq)).sort((a, b) => a.seq - b.seq);
    if (!fresh.length) return 0;

    // Looks first: a tap must never point at one that is not there.
    const trees = fresh.filter((e) => e.type === 'screen_tree');
    const lookOf = new Map(); // "screen|hash" → look id
    const wanted = new Map(fresh.filter((e) => e.tree_hash).map((e) => [`${e.screen_id}|${e.tree_hash}`, e]));
    const screens = await nameIds(on, [...wanted.values()].map((e) => e.screen_id));
    for (const [key, e] of wanted) {
      const tree = trees.find((t) => `${t.screen_id}|${t.tree_hash}` === key);
      let [look] = await q('SELECT id, last_seen < current_date old FROM looks WHERE screen_id=$1 AND hash=$2', [screens.get(e.screen_id), e.tree_hash], on);
      if (!look && tree) {
        [look] = await q('INSERT INTO looks (screen_id,hash,w,h,nodes) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (screen_id,hash) DO UPDATE SET last_seen=current_date RETURNING id',
          [screens.get(e.screen_id), e.tree_hash, tree.viewport.w, tree.viewport.h, await squeeze(tree.nodes)], on);
      }
      if (look?.old) await on.query('UPDATE looks SET last_seen=current_date WHERE id=$1', [look.id]);
      if (look) lookOf.set(key, look.id);
    }

    // Boxes sent as layout_keyframe are already part of the looks.
    const kept = fresh.filter((e) => e.type !== 'layout_keyframe').map((e) => {
      const { tree_hash, nodes, viewport, ...rest } = e;
      const look = lookOf.get(`${e.screen_id}|${tree_hash}`);
      if (look) rest.look = look;
      // How far each container was scrolled when the look was taken belongs to the visit.
      const moved = nodes?.filter((n) => n.sx || n.sy).map((n) => [n.id, [Math.round(n.sx ?? 0), Math.round(n.sy ?? 0)]]);
      if (moved?.length) rest.scroll = Object.fromEntries(moved);
      return rest;
    });
    if (kept.length) {
      await on.query('INSERT INTO packs (session_id,first_seq,data) VALUES ($1,$2,$3)', [s.id, kept[0].seq, await squeeze(pack(kept))]);
    }

    const { at, used, ms } = follow(fresh, s.at);
    const names = await nameIds(on, [...used.keys()].map((k) => k.slice(2)));
    const counted = new Set(at.had);
    const rows = [...used].map(([k, [n, t]]) => [Number(k[0]), names.get(k.slice(2)), n, Math.round(t)])
      .map((r) => [...r, counted.has(`${r[0]}|${r[1]}`) ? 0 : 1]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    at.had = [...new Set([...counted, ...rows.map((r) => `${r[0]}|${r[1]}`)])]; // counted once per visit
    if (rows.length) {
      await on.query(
        `INSERT INTO used (user_id,kind,name_id,n,ms,visits) SELECT $1, * FROM unnest($2::smallint[],$3::int[],$4::int[],$5::int[],$6::int[])
         ON CONFLICT (user_id,kind,name_id) DO UPDATE SET n=used.n+EXCLUDED.n, ms=used.ms+EXCLUDED.ms, visits=used.visits+EXCLUDED.visits`,
        [s.user_id, ...[0, 1, 2, 3, 4].map((c) => rows.map((r) => r[c]))]);
    }

    const heat = new Map();
    for (const e of fresh) {
      const look = e.type === 'tap' && e.node && lookOf.get(`${e.screen_id}|${e.tree_hash}`);
      if (!look) continue;
      const parts = await partsOf(look, on);
      const node = parts.index.get(e.node);
      if (node === undefined) continue;
      const [w, h] = parts.sizes[node];
      const key = [look, node, spot(e.ny, h) * GRID + spot(e.nx, w), names.get(targetOf(e))].join();
      heat.set(key, (heat.get(key) ?? 0) + 1);
    }
    if (heat.size) {
      const spots = [...heat].map(([k, n]) => [...k.split(',').map(Number), n]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
      await on.query(
        `INSERT INTO heat (look_id,node,cell,target_id,n) SELECT * FROM unnest($1::int[],$2::smallint[],$3::smallint[],$4::int[],$5::int[])
         ON CONFLICT (look_id,node,cell,target_id) DO UPDATE SET n=heat.n+EXCLUDED.n`,
        [0, 1, 2, 3, 4].map((c) => spots.map((r) => r[c])));
    }

    const ranges = `{${fresh.map((e) => `[${e.seq},${e.seq}]`).join()}}`;
    await on.query('UPDATE sessions SET started=least(started,$2), last=greatest(last,$3), ms=ms+$4, events=events+$5, at=$6, seen=seen+$7::int4multirange, touched=now() WHERE id=$1',
      [s.id, first, last, Math.round(ms), kept.length, at, ranges]);
    await on.query('UPDATE users SET last=greatest(last,$2), ms=ms+$3, events=events+$4, visits=visits+$5, platform=$6 WHERE id=$1',
      [s.user_id, last, Math.round(ms), kept.length, s.is_new ? 1 : 0, platform]);
    return fresh.length;
  }

  /** Runs `work` completely or not at all. */
  async function whole(work) {
    const on = await db.connect();
    try {
      await on.query('BEGIN');
      const result = await work(on);
      await on.query('COMMIT');
      return result;
    } catch (e) {
      await on.query('ROLLBACK').catch(() => {});
      known.clear(); // may hold looks that were just rolled back
      throw e;
    } finally {
      on.release();
    }
  }

  /** Stores one upload. Returns how many events were new. */
  function store(batch, events) {
    const bySession = new Map();
    for (const e of events) bySession.set(e.session_id, [...(bySession.get(e.session_id) ?? []), e]);
    return whole(async (on) => {
      let n = 0;
      for (const sid of [...bySession.keys()].sort()) n += await storeSession(on, batch, sid, bySession.get(sid));
      return n;
    });
  }

  /**
   * Archives visits without a new upload for `idle` minutes. If the app sends the end of a visit
   * later (it was closed and opened again), that small part is packed and stays beside it.
   */
  async function settle(idle = 45) {
    let done = 0;
    for (;;) {
      const n = await whole(async (on) => {
        // Visits receiving an upload right now are locked: they are not finished, so skip them.
        const due = await q(`SELECT id, last, block IS NOT NULL late FROM sessions WHERE touched < now() - make_interval(mins => $1)
                             ORDER BY touched LIMIT 200 FOR UPDATE SKIP LOCKED`, [idle], on);
        const parts = [];
        let start = 0;
        for (const s of due) {
          const list = await running(s.id, on);
          if (!list.length) continue;
          const ids = new Map();
          for (const look of new Set(list.map((e) => e.look).filter(Boolean))) ids.set(look, (await partsOf(look, on))?.ids);
          const data = await toLean(list, (look) => ids.get(look));
          await on.query('DELETE FROM packs WHERE session_id=$1', [s.id]);
          if (s.late) await on.query('INSERT INTO late (session_id,data) VALUES ($1,$2)', [s.id, data]);
          else {
            parts.push({ id: s.id, last: s.last, start, size: data.length, data });
            start += data.length;
          }
        }
        if (parts.length) {
          const until = new Date(Math.max(...parts.map((p) => p.last)));
          const [block] = await q('INSERT INTO archive (until,data) VALUES ($1,$2) RETURNING id', [until, Buffer.concat(parts.map((p) => p.data))], on);
          await on.query('UPDATE sessions s SET block=$1, start=p.start, size=p.size FROM unnest($2::int[],$3::int[],$4::int[]) p(id,start,size) WHERE s.id=p.id',
            [block.id, parts.map((p) => p.id), parts.map((p) => p.start), parts.map((p) => p.size)]);
        }
        // Where the user was is only needed if the visit did not end properly and may go on.
        await on.query("UPDATE sessions SET touched=NULL, at=CASE WHEN at->>'since' IS NULL THEN NULL ELSE at END WHERE id = ANY($1)", [due.map((s) => s.id)]);
        return due.length;
      });
      if (!n) return done;
      done += n;
    }
  }

  // ── reading ──

  const open = (block, on) => fromLean(block, async (look) => (await partsOf(look, on))?.ids);

  /** Uploads of a visit that are not archived yet. */
  async function running(sessionId, on = db) {
    const rows = await q('SELECT data FROM packs WHERE session_id=$1 ORDER BY first_seq', [sessionId], on);
    return rows.flatMap((r) => unpack(unsqueeze(r.data))).sort((a, b) => a.seq - b.seq);
  }

  /** All events of one visit, in order. Empty once older than keepDays. */
  async function events(sessionId) {
    const [old] = await q('SELECT substring(a.data FROM s.start+1 FOR s.size) data FROM sessions s JOIN archive a ON a.id=s.block WHERE s.id=$1', [sessionId]);
    const rest = await running(sessionId);
    if (!old) return rest;
    const parts = [await open(old.data)];
    for (const r of await q('SELECT data FROM late WHERE session_id=$1', [sessionId])) parts.push(await open(r.data));
    return [...parts.flat(), ...rest].sort((a, b) => a.ts - b.ts); // archived events have no numbers any more
  }

  const lookRow = (r) => ({ id: r.id, screen_id: r.screen, viewport: { w: r.w, h: r.h }, nodes: unsqueeze(r.nodes) });

  async function session(sid) {
    const [s] = await q('SELECT id FROM sessions WHERE sid=$1', [sid]);
    const list = s ? await events(s.id) : [];
    const ids = [...new Set(list.map((e) => e.look).filter(Boolean))];
    const looks = await q('SELECT l.*, n.name screen FROM looks l JOIN names n ON n.id=l.screen_id WHERE l.id = ANY($1)', [ids]);
    return { events: list, trees: Object.fromEntries(looks.map((r) => [r.id, lookRow(r)])) };
  }

  const usage = (kind) => q(
    `SELECT n.name id, count(*)::int users, sum(u.n)::float8 n, sum(u.ms)::float8 ms, sum(u.visits)::float8 visits
     FROM used u JOIN names n ON n.id=u.name_id
     WHERE u.kind=$1 GROUP BY 1 ORDER BY users DESC, n DESC, ms DESC LIMIT 50`, [kind]);

  async function summary() {
    const [[totals], screens, taps, custom, products] = await Promise.all([
      q(`SELECT count(*)::int users, coalesce(sum(visits),0)::float8 sessions, coalesce(sum(ms),0)::float8 ms, coalesce(sum(events),0)::float8 events,
           count(*) FILTER (WHERE last > now() - interval '3 minutes')::int active FROM users`),
      usage(SCREEN), usage(TAP), usage(EVENT), usage(PRODUCT),
    ]);
    const visits = (rows, id) => rows.find((r) => r.id === id)?.visits ?? 0;
    const funnel = { sessions: totals.sessions, product: visits(screens, 'product'), add_to_cart: visits(custom, 'add_to_cart'), purchase: visits(custom, 'purchase_completed') };
    return { totals, funnel, screens, taps, custom, products, sessions: await sessions() };
  }

  async function sessions(userId = null, limit = 20) {
    const rows = await q(
      `SELECT s.id, s.sid session_id, s.user_id, p.name platform, s.started, s.last, s.ms::float8 ms, s.events n FROM sessions s JOIN names p ON p.id=s.platform
       WHERE $1::int IS NULL OR s.user_id=$1 ORDER BY s.id DESC LIMIT $2`, [userId, limit]);
    for (const s of rows) {
      s.steps = (await events(s.id)).filter((e) => ['screen_view', 'tap', 'custom', 'error_summary'].includes(e.type))
        .map((e) => e.name === 'product_viewed' ? `◆ ${e.props?.product_id}` : e.name ?? (e.type === 'screen_view' ? `▸ ${e.screen_id}` : e.type === 'tap' ? `tap ${e.target_id}` : e.type));
      delete s.id;
    }
    return rows;
  }

  const users = () => q(
    `SELECT u.id, u.first_seen, u.last, u.visits sessions, u.ms::float8 ms, u.events::float8 events, p.name platform
     FROM users u JOIN names p ON p.id=u.platform ORDER BY u.last DESC LIMIT 200`);

  async function user(id) {
    const rows = await q(
      `SELECT u.kind, n.name id, u.n, u.ms::float8 ms FROM used u JOIN names n ON n.id=u.name_id
       WHERE u.user_id=$1 AND u.kind IN (${SCREEN},${EVENT},${PRODUCT}) ORDER BY u.ms DESC, u.n DESC`, [id]);
    const of = (k) => rows.filter((r) => r.kind === k);
    return { screens: of(SCREEN), products: of(PRODUCT), custom: of(EVENT), sessions: await sessions(id) };
  }

  /** The looks of a page on phones or computers, with the taps counted on each. */
  async function heatOf(screen, phone) {
    const looks = (await q(
      'SELECT l.*, n.name screen FROM looks l JOIN names n ON n.id=l.screen_id WHERE n.name=$1 AND (l.w < 600)=$2 ORDER BY l.last_seen DESC, l.id DESC LIMIT 300', [screen, phone])).map(lookRow);
    const taps = await q('SELECT h.look_id look, h.node, h.cell, h.n, n.name target FROM heat h JOIN names n ON n.id=h.target_id WHERE h.look_id = ANY($1)', [looks.map((l) => l.id)]);
    return { looks, taps };
  }

  // ── housekeeping ──

  /** Removes visits older than keepDays. Users, counts, time spent and hotspots stay. */
  async function tidy() {
    const r = await db.query('DELETE FROM sessions WHERE last < now() - make_interval(days => $1)', [keepDays]);
    await db.query('DELETE FROM archive WHERE until < now() - make_interval(days => $1)', [keepDays]);
    await db.query('DELETE FROM looks l WHERE l.last_seen < current_date - $1::int - 1 AND NOT EXISTS (SELECT 1 FROM heat h WHERE h.look_id=l.id)', [keepDays]);
    return r.rowCount;
  }

  async function size() {
    const [r] = await q(`SELECT sum(pg_total_relation_size(c))::float8 bytes FROM unnest(ARRAY['names','users','sessions','used','looks','heat','packs','late','archive']::regclass[]) c`);
    return r.bytes;
  }

  return { db, store, settle, session, events, summary, users, user, heatOf, tidy, size };
}
