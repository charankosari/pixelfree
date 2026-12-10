// Test backend: receives pixelfree batches, stores them in Postgres, shows them on a local page.
// Also serves the web build of the app, so a single URL opens the shop AND collects its events.
//
//   POST /v1/events/batch   what the SDK calls (protocol/README.md §1)
//   GET  /                  the shop (web build in dist/)
//   GET  /admin             collected data — this PC only, never through the tunnel
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import Ajv2020Module from 'ajv/dist/2020.js';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4100);
const PROJECT_KEY = process.env.PROJECT_KEY ?? 'pk_mini_shop';
const DIST = resolve(here, '../dist');
const MAX_BODY = 1 << 20; // protocol: 1 MiB decompressed

// ── validation, straight from the protocol schema ──
const schema = JSON.parse(readFileSync(resolve(here, '../../../protocol/schema/batch.v1.schema.json'), 'utf8'));
const Ajv2020 = Ajv2020Module.default ?? Ajv2020Module;
const ajv = new Ajv2020({ strict: false, allErrors: false });
ajv.addSchema(schema);
const validEvent = ajv.compile({ $ref: `${schema.$id}#/$defs/event` });
// Same envelope, but events are checked one by one so a bad event doesn't sink the batch.
const validEnvelope = ajv.compile({ ...schema, $id: 'envelope', properties: { ...schema.properties, events: { type: 'array', minItems: 1, maxItems: 500 } } });

// ── storage ──
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://shop@127.0.0.1:55432/postgres', max: 5 });
db.on('error', (e) => console.error('db:', e.message));
await db.query(`
  CREATE TABLE IF NOT EXISTS events (
    id          uuid PRIMARY KEY,
    batch_id    uuid NOT NULL,
    anon_id     uuid NOT NULL,
    session_id  uuid NOT NULL,
    seq         integer NOT NULL,
    type        text NOT NULL,
    purpose     text NOT NULL,
    screen_id   text,
    target_id   text,
    name        text,
    props       jsonb,
    platform    text NOT NULL,
    app_version text NOT NULL,
    ts          timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    raw         jsonb NOT NULL
  );
  -- Each distinct screen look is stored once; events refer to it by hash (protocol §4e).
  CREATE TABLE IF NOT EXISTS screen_trees (
    screen_id  text NOT NULL,
    tree_hash  text NOT NULL,
    viewport   jsonb NOT NULL,
    nodes      jsonb NOT NULL,
    last_seen  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (screen_id, tree_hash)
  );
  CREATE INDEX IF NOT EXISTS events_session ON events (session_id, seq);
  CREATE INDEX IF NOT EXISTS events_type_ts ON events (type, ts);
`);

/** Moves the tree out of its event, leaving the hash and how far each container was scrolled. */
function splitTree(e) {
  const { nodes, ...rest } = e;
  const scroll = Object.fromEntries(nodes.filter((n) => n.sx || n.sy).map((n) => [n.id, [n.sx ?? 0, n.sy ?? 0]]));
  return { ...rest, scroll };
}

async function store(batch, events) {
  const trees = events.filter((e) => e.type === 'screen_tree');
  for (const e of trees) {
    // Trees first: an event must never point at a tree that is not there.
    await db.query(
      `INSERT INTO screen_trees (screen_id, tree_hash, viewport, nodes) VALUES ($1,$2,$3,$4)
       ON CONFLICT (screen_id, tree_hash) DO UPDATE SET last_seen = now()`,
      [e.screen_id, e.tree_hash, JSON.stringify(e.viewport), JSON.stringify(e.nodes)],
    );
  }
  events = events.map((e) => (e.type === 'screen_tree' ? splitTree(e) : e));
  const rows = events.map((e) => ({
    id: e.id, batch_id: batch.batch_id, anon_id: batch.anon_id, session_id: e.session_id, seq: e.seq,
    type: e.type, purpose: e.purpose, screen_id: e.screen_id ?? null, target_id: e.target_id ?? null,
    name: e.name ?? null, props: e.props ?? null, platform: batch.device.platform,
    app_version: batch.app.version, ts: new Date(e.ts).toISOString(), raw: e,
  }));
  // Retries resend the same ids, so conflicts are simply already stored.
  const r = await db.query(
    `INSERT INTO events (id,batch_id,anon_id,session_id,seq,type,purpose,screen_id,target_id,name,props,platform,app_version,ts,raw)
     SELECT * FROM jsonb_to_recordset($1::jsonb) AS t(id uuid,batch_id uuid,anon_id uuid,session_id uuid,seq int,type text,purpose text,
       screen_id text,target_id text,name text,props jsonb,platform text,app_version text,ts timestamptz,raw jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(rows)],
  );
  return r.rowCount;
}

// ── http ──
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'body too large');
    chunks.push(c);
  }
  let buf = Buffer.concat(chunks);
  if (req.headers['content-encoding'] === 'gzip') {
    try {
      buf = gunzipSync(buf, { maxOutputLength: MAX_BODY });
    } catch (e) {
      throw e.code === 'ERR_BUFFER_TOO_LARGE' ? new HttpError(413, 'body too large') : new HttpError(400, 'bad gzip');
    }
  }
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad json');
  }
}

async function ingest(req, res) {
  if (req.headers['x-project-key'] !== PROJECT_KEY) throw new HttpError(401, 'unknown project key');
  const batch = await readBody(req);
  if (!validEnvelope(batch)) throw new HttpError(400, ajv.errorsText(validEnvelope.errors));
  if (batch.project_key !== PROJECT_KEY) throw new HttpError(401, 'unknown project key');
  const ok = [];
  const rejected = [];
  batch.events.forEach((e, index) => {
    if (validEvent(e)) ok.push(e);
    else rejected.push({ index, reason: ajv.errorsText(validEvent.errors) });
  });
  const stored = ok.length ? await store(batch, ok) : 0;
  const via = req.headers['cf-connecting-ip'] ? 'tunnel' : 'local';
  console.log(`${new Date().toLocaleTimeString()} batch ${batch.batch_id.slice(0, 8)} via ${via}: ${stored} stored, ${ok.length - stored} duplicate, ${rejected.length} rejected`);
  if (rejected.length) console.log('  ', JSON.stringify(rejected.slice(0, 3)));
  json(res, 202, { accepted: ok.length, rejected });
}

const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

/** cloudflared connects from 127.0.0.1 too, but Cloudflare always adds cf-connecting-ip. */
function isLocal(req) {
  const a = req.socket.remoteAddress ?? '';
  const loopback = a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  return loopback && !req.headers['cf-connecting-ip'] && !req.headers['cf-ray'] && (host === 'localhost' || host === '127.0.0.1');
}

async function summary() {
  const q = async (sql) => (await db.query(sql)).rows;
  const [totals, screens, taps, funnel, custom, sessions] = await Promise.all([
    q(`SELECT count(*)::int events, count(DISTINCT session_id)::int sessions, count(DISTINCT anon_id)::int users,
         count(*) FILTER (WHERE type='screen_view')::int screen_views, count(*) FILTER (WHERE type='tap')::int taps FROM events`),
    q(`SELECT screen_id label, count(*)::int n FROM events WHERE type='screen_view' GROUP BY 1 ORDER BY 2 DESC LIMIT 12`),
    q(`SELECT target_id label, count(*)::int n FROM events WHERE type='tap' GROUP BY 1 ORDER BY 2 DESC LIMIT 12`),
    q(`SELECT count(DISTINCT session_id)::int sessions,
         count(DISTINCT session_id) FILTER (WHERE type='screen_view' AND screen_id='product')::int product,
         count(DISTINCT session_id) FILTER (WHERE name='add_to_cart')::int add_to_cart,
         count(DISTINCT session_id) FILTER (WHERE name='purchase_completed')::int purchase FROM events`),
    q(`SELECT name label, count(*)::int n FROM events WHERE type='custom' GROUP BY 1 ORDER BY 2 DESC LIMIT 12`),
    q(`SELECT session_id, min(platform) platform, min(ts) started, count(*)::int n,
         round(extract(epoch FROM max(ts)-min(ts)))::int seconds,
         array_agg(coalesce(name, CASE type WHEN 'screen_view' THEN '▸ '||screen_id WHEN 'tap' THEN 'tap '||target_id ELSE type END) ORDER BY seq)
           FILTER (WHERE type IN ('screen_view','tap','custom','error_summary')) steps
       FROM events GROUP BY 1 ORDER BY started DESC LIMIT 20`),
  ]);
  return { totals: totals[0], funnel: funnel[0], screens, taps, custom, sessions };
}

// ── hotspots and session preview, built only from stored events ──

/** Node id → position in the fully unrolled page (scroll offsets ignored), plus its parent. */
function placeNodes(nodes) {
  const abs = [];
  nodes.forEach((n, i) => {
    const p = n.p < 0 ? { x: 0, y: 0 } : abs[n.p];
    abs[i] = { x: p.x + n.x, y: p.y + n.y };
  });
  return new Map(nodes.map((n, i) => [n.id, { ...abs[i], w: n.w, h: n.h, parent: n.p < 0 ? null : nodes[n.p].id }]));
}

async function hotspots(screen, device) {
  const trees = (await db.query('SELECT tree_hash, viewport, nodes FROM screen_trees WHERE screen_id=$1 ORDER BY last_seen DESC LIMIT 500', [screen])).rows
    .filter((t) => (t.viewport.w < 600) === (device === 'phone'));
  if (!trees.length) return { tree: null, points: [], targets: [], unplaced: 0 };
  // Draw on the fullest version of the page (all categories, a filled cart); the newest if tied.
  const base = trees.reduce((a, b) => (b.nodes.length > a.nodes.length ? b : a));
  const onBase = new Set(base.nodes.map((n) => n.id));
  const placed = new Map(trees.map((t) => [t.tree_hash, placeNodes(t.nodes)]));
  const taps = (await db.query(
    `SELECT target_id, raw FROM events WHERE type='tap' AND screen_id=$1 AND raw->>'tree_hash' = ANY($2) ORDER BY ts DESC LIMIT 20000`,
    [screen, trees.map((t) => t.tree_hash)])).rows;

  const points = [];
  const counts = new Map();
  let unplaced = 0;
  for (const { target_id, raw } of taps) {
    counts.set(target_id, (counts.get(target_id) ?? 0) + 1);
    const seen = placed.get(raw.tree_hash);
    const hit = seen.get(raw.node);
    // This user's page may have had other content: climb to the nearest part both pages share.
    let id = raw.node;
    while (id && !onBase.has(id)) id = seen.get(id)?.parent;
    const part = id && seen.get(id);
    const isRoot = id === base.nodes[0].id && raw.node !== id;
    if (!hit || !part || isRoot) {
      unplaced++;
      continue;
    }
    const unit = (v) => Math.min(1, Math.max(0, v));
    points.push({ node: id, nx: unit((hit.x + raw.nx * hit.w - part.x) / part.w), ny: unit((hit.y + raw.ny * hit.h - part.y) / part.h) });
  }
  const targets = [...counts].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
  return { tree: { viewport: base.viewport, nodes: base.nodes }, points, targets, unplaced };
}

async function session(id) {
  const events = (await db.query("SELECT raw FROM events WHERE session_id=$1 AND type <> 'layout_keyframe' ORDER BY seq LIMIT 5000", [id])).rows.map((r) => r.raw);
  const hashes = [...new Set(events.map((e) => e.tree_hash).filter(Boolean))];
  const { rows } = await db.query('SELECT screen_id, tree_hash, viewport, nodes FROM screen_trees WHERE tree_hash = ANY($1)', [hashes]);
  return { events, trees: Object.fromEntries(rows.map((t) => [t.tree_hash, t])) };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.map': 'application/json' };

async function serveApp(path, res) {
  const file = resolve(DIST, '.' + decodeURIComponent(path));
  if (file !== DIST && !file.startsWith(DIST + sep)) throw new HttpError(404, 'not found');
  const target = extname(file) ? file : join(DIST, 'index.html'); // single-page app
  let body;
  try {
    body = await readFile(target);
  } catch {
    throw new HttpError(404, target.endsWith('index.html') ? 'No web build yet: run `pnpm web:build`' : 'not found');
  }
  res.writeHead(200, { 'content-type': TYPES[extname(target)] ?? 'application/octet-stream' }).end(body);
}

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/v1/events/batch') {
      // Lets `expo start --web` (another origin) send events during development.
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', 'content-type, content-encoding, x-project-key, connection');
      res.setHeader('access-control-allow-methods', 'POST');
      if (req.method === 'OPTIONS') return void res.writeHead(204).end();
      if (req.method !== 'POST') throw new HttpError(405, 'POST only');
      return await ingest(req, res);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'GET only');
    if (path === '/healthz') return json(res, 200, { ok: true });
    if (path === '/admin' || path.startsWith('/admin/')) {
      if (!isLocal(req)) throw new HttpError(404, 'not found');
      const query = new URL(req.url, 'http://x').searchParams;
      if (path === '/admin/summary') return json(res, 200, await summary());
      if (path === '/admin/hotspots') return json(res, 200, await hotspots(query.get('screen') ?? '', query.get('device') ?? 'phone'));
      if (path === '/admin/session') {
        const id = query.get('id') ?? '';
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'bad session id');
        return json(res, 200, await session(id));
      }
      return void res.writeHead(200, { 'content-type': TYPES['.html'] }).end(await readFile(join(here, 'admin.html')));
    }
    await serveApp(path, res);
  } catch (e) {
    const status = e.status ?? (e instanceof URIError ? 400 : 503); // 5xx tells the SDK to keep the batch and retry
    if (!e.status) console.error(e);
    if (!res.headersSent) json(res, status, { error: e.status ? e.message : 'temporarily unavailable' });
  }
});
server.listen(PORT, () => console.log(`Shop:  http://localhost:${PORT}\nAdmin: http://localhost:${PORT}/admin`));
