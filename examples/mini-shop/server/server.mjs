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
import { GRID, openStore } from './store.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4100);
const PROJECT_KEY = process.env.PROJECT_KEY ?? 'pk_mini_shop';
const DIST = resolve(here, '../dist');
/** The shop's own product list. The app only sends product ids; names and photos are looked up here. */
const CATALOG = JSON.parse(readFileSync(resolve(here, '../src/products.json'), 'utf8'));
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
const KEEP_DAYS = Number(process.env.KEEP_DAYS ?? 30);
const db = await openStore(process.env.DATABASE_URL ?? 'postgres://shop@127.0.0.1:55432/postgres', { keepDays: KEEP_DAYS });
const tidy = () => db.tidy().then((n) => n && console.log(`Removed ${n} old visits`), (e) => console.error('tidy:', e.message));
void tidy();
setInterval(tidy, 6 * 3600_000).unref();
const settle = () => db.settle().then((n) => n && console.log(`Packed ${n} finished visits`), (e) => console.error('settle:', e.message));
void settle();
setInterval(settle, 5 * 60_000).unref();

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
  const stored = ok.length ? await db.store(batch, ok) : 0;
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

// ── hotspots and session preview, built only from stored events ──

/** Node id → position in the fully unrolled page (scroll offsets ignored), plus its parent. */
function placeNodes(nodes) {
  const abs = [];
  nodes.forEach((n, i) => {
    const p = n.p < 0 ? { x: 0, y: 0 } : abs[n.p];
    abs[i] = { x: p.x + n.x, y: p.y + n.y };
  });
  return new Map(nodes.map((n, i) => [n.id, { ...abs[i], w: n.w, h: n.h, k: n.k, parent: n.p < 0 ? null : nodes[n.p].id }]));
}

async function hotspots(screen, device) {
  const { looks: trees, taps } = await db.heatOf(screen, device === 'phone');
  if (!trees.length) return { tree: null, points: [], targets: [], unplaced: 0 };
  // Draw on the fullest version of the page (all categories, a filled cart); the newest if tied.
  const base = trees.reduce((a, b) => (b.nodes.length > a.nodes.length ? b : a));
  const placed = new Map(trees.map((t) => [t.id, placeNodes(t.nodes)]));
  const basePlaces = placed.get(base.id);
  // Automatic ids follow the view hierarchy, and navigation may add an invisible wrapper that
  // renames everything below it. Such parts are recognized by kind and box instead.
  const near = (a, b) => Math.abs(a - b) <= 2;
  const twins = new Map();
  const onBase = (tree, id) => {
    if (basePlaces.has(id)) return id;
    const key = `${tree}|${id}`;
    if (!twins.has(key)) {
      const s = placed.get(tree).get(id);
      const wholeScreen = s.w >= base.viewport.w - 2 && s.h >= base.viewport.h - 2;
      const twin = !wholeScreen && [...basePlaces].find(([, b]) => b.k === s.k && near(b.x, s.x) && near(b.y, s.y) && near(b.w, s.w) && near(b.h, s.h));
      twins.set(key, twin ? twin[0] : null);
    }
    return twins.get(key);
  };
  const points = [];
  const counts = new Map();
  let unplaced = 0;
  const nodesOf = new Map(trees.map((t) => [t.id, t.nodes]));
  for (const { look, node, cell, n, target } of taps) {
    counts.set(target, (counts.get(target) ?? 0) + n);
    const seen = placed.get(look);
    const tapped = nodesOf.get(look)[node].id;
    const hit = seen.get(tapped);
    // This user's page may have had other content: climb to the nearest part both pages share.
    let own = tapped;
    while (own && !onBase(look, own)) own = seen.get(own).parent;
    const part = own && seen.get(own);
    const id = own && onBase(look, own);
    if (!part || (id === base.nodes[0].id && tapped !== own)) {
      unplaced += n;
      continue;
    }
    const unit = (v) => Math.min(1, Math.max(0, v));
    const at = (c) => (c + 0.5) / GRID;
    points.push({ node: id, n, nx: unit((hit.x + at(cell % GRID) * hit.w - part.x) / part.w), ny: unit((hit.y + at(Math.floor(cell / GRID)) * hit.h - part.y) / part.h) });
  }
  const targets = [...counts].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
  return { tree: { viewport: base.viewport, nodes: base.nodes }, points, targets, unplaced };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.map': 'application/json' };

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
      if (path === '/admin/summary') return json(res, 200, { ...(await db.summary()), bytes: await db.size(), keepDays: KEEP_DAYS });
      if (path === '/admin/users') return json(res, 200, await db.users());
      if (path === '/admin/user') return json(res, 200, await db.user(Number.parseInt(query.get('id') ?? '', 10) || 0));
      if (path === '/admin/catalog') return json(res, 200, CATALOG);
      if (path.startsWith('/admin/photo/')) {
        const p = CATALOG.find((c) => c.id === path.slice(13));
        if (!p) throw new HttpError(404, 'not found');
        const photo = await readFile(resolve(here, `../assets/products/${p.id}.jpg`));
        return void res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'max-age=3600' }).end(photo);
      }
      if (path === '/admin/hotspots') return json(res, 200, await hotspots(query.get('screen') ?? '', query.get('device') ?? 'phone'));
      if (path === '/admin/session') {
        const id = query.get('id') ?? '';
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'bad session id');
        return json(res, 200, await db.session(id));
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
