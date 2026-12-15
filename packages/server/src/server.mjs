// The HTTP side: receives batches from the SDKs and serves the dashboard.
//
//   POST /v1/events/batch   what every pixelfree SDK calls (protocol/README.md §1)
//   GET  /dashboard         this computer only, unless DASHBOARD_TOKEN is set
//   GET  /…                 optionally an app's web build
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import Ajv2020Module from 'ajv/dist/2020.js';
import { EXPORTS } from './csv.mjs';
import { openEngine } from './engine.mjs';

export { openEngine };
const here = dirname(fileURLToPath(import.meta.url)), WEB = resolve(here, '../web');
const MAX_BODY = 1 << 20; // protocol: 1 MiB unpacked
const unzip = promisify(gunzip), zip = promisify(gzip);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.map': 'application/json' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Checks batches against the protocol schema. Events one by one, so a bad one does not sink the batch. */
function validator() {
  // Published package: ../schema (copied at pack time). Inside the repository: protocol/schema.
  const paths = [resolve(here, '../schema/batch.v1.schema.json'), resolve(here, '../../../protocol/schema/batch.v1.schema.json')];
  const found = paths.find((p) => existsSync(p));
  if (!found) throw new Error(`pixelfree protocol schema not found (looked in ${paths.join(', ')})`);
  const schema = JSON.parse(readFileSync(found, 'utf8'));
  const ajv = new (Ajv2020Module.default ?? Ajv2020Module)({ strict: false });
  ajv.addSchema(schema);
  const event = ajv.compile({ $ref: `${schema.$id}#/$defs/event` });
  const envelope = ajv.compile({ ...schema, $id: 'envelope', properties: { ...schema.properties, events: { type: 'array', minItems: 1, maxItems: 500 } } });
  return (batch) => {
    if (!envelope(batch)) throw new HttpError(400, ajv.errorsText(envelope.errors));
    const good = [], rejected = [];
    batch.events.forEach((e, index) => (event(e) ? good.push(e) : rejected.push({ index, reason: ajv.errorsText(event.errors) })));
    return { good, rejected };
  };
}

function userId(given) {
  const id = String(given ?? '').toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(400, 'bad id');
  return id;
}
/** "page:Cart" and "event:add_to_cart", 2 to 8 of them */
function funnelSteps(given) {
  const steps = given.map((s) => /^(page|event):(.{1,200})$/.exec(s)).map((m) => m && { kind: m[1], name: m[2] });
  if (steps.length < 2 || steps.length > 8 || steps.includes(null)) throw new HttpError(400, 'a funnel needs 2 to 8 steps like page:Cart or event:add_to_cart');
  return steps;
}

/**
 * database, coldDatabase: see db/index.mjs.   projectKey: the key your apps send.
 * catalog: () => { product_id: { "42": { name, photo } } }   names and photos for items, from your own data
 * app: folder of a web build to serve at /.   title: shown on the dashboard.   demo: marks the data as made up
 */
export async function startServer({ database, coldDatabase, projectKey, port = 4200, token = null, catalog = () => ({}), photos = null, app = null, title = 'Analytics', demo = false, log = console.log, ...options }) {
  const engine = await openEngine(database, { coldUrl: coldDatabase, ...options });
  const check = validator();
  const digest = (s) => createHash('sha256').update(String(s)).digest();

  const every = (ms, what, job) => {
    const run = () => job().then((n) => n && log(`${what} ${n} visits`), (e) => console.error(`${what}:`, e.message));
    void run();
    const t = setInterval(run, ms);
    t.unref();
    return t;
  };
  const timers = [every(5 * 60_000, 'Packed', () => engine.finish()), every(6 * 3_600_000, 'Removed', () => engine.tidy())];

  async function body(req) {
    const parts = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw new HttpError(413, 'body too large');
      parts.push(c);
    }
    let all = Buffer.concat(parts);
    if (req.headers['content-encoding'] === 'gzip') {
      all = await unzip(all, { maxOutputLength: MAX_BODY }).catch((e) => {
        throw e.code === 'ERR_BUFFER_TOO_LARGE' ? new HttpError(413, 'body too large') : new HttpError(400, 'bad gzip');
      });
    }
    try {
      return JSON.parse(all.toString('utf8'));
    } catch {
      throw new HttpError(400, 'bad json');
    }
  }

  async function json(req, res, status, value) {
    let out = Buffer.from(JSON.stringify(value));
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    if (out.length > 2000 && /gzip/.test(req.headers['accept-encoding'] ?? '')) {
      out = await zip(out, { level: 4 });
      headers['content-encoding'] = 'gzip';
    }
    res.writeHead(status, headers).end(out);
  }

  async function receive(req, res) {
    if (req.headers['x-project-key'] !== projectKey) throw new HttpError(401, 'unknown project key');
    const batch = await body(req), { good, rejected } = check(batch);
    if (batch.project_key !== projectKey) throw new HttpError(401, 'unknown project key');
    if (good.length) await engine.accept({ ...batch, events: good });
    if (rejected.length) console.warn(`Left out ${rejected.length} events:`, JSON.stringify(rejected.slice(0, 3)));
    await json(req, res, 202, { accepted: good.length, rejected });
  }

  /** The dashboard: this computer only, or anyone with the token. Tunnels connect from here too, but say so. */
  function mayLook(req, url) {
    if (token) {
      const given = url.searchParams.get('token') ?? /(?:^|; )pf_token=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
      return timingSafeEqual(digest(given), digest(token));
    }
    const from = req.socket.remoteAddress ?? '', host = (req.headers.host ?? '').replace(/:\d+$/, '');
    const forwarded = ['x-forwarded-for', 'forwarded', 'cf-connecting-ip', 'cf-ray'].some((h) => req.headers[h]);
    return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(from) && !forwarded && ['localhost', '127.0.0.1'].includes(host);
  }

  async function dashboard(req, res, url) {
    if (!mayLook(req, url)) throw new HttpError(404, 'not found');
    const what = url.pathname.slice('/dashboard'.length).replace(/^\//, ''), q = url.searchParams;
    if (token && q.get('token')) res.setHeader('set-cookie', `pf_token=${encodeURIComponent(q.get('token'))}; HttpOnly; SameSite=Strict; Path=/dashboard`);
    const device = q.get('device') === 'wide' ? 'wide' : 'phone', page = q.get('page') ?? '';
    const days = Math.min(365, Math.max(1, Number.parseInt(q.get('days') ?? '7', 10) || 7));
    if ((what === 'api/settings' || what === 'api/erase') && req.method === 'POST') {
      // Only this page may change anything, not another website open in the same browser.
      if (req.headers['content-type'] !== 'application/json') throw new HttpError(415, 'json only');
      const next = await body(req);
      if (what === 'api/erase') {
        const visits = await engine.erase(userId(next?.id));
        if (visits === null) throw new HttpError(404, 'not found');
        return json(req, res, 200, { erased: true, visits });
      }
      return json(req, res, 200, await engine.saveSettings(next).catch((e) => { throw e.fromDb ? e : new HttpError(400, e.message) }));
    }
    if (req.method !== 'GET') throw new HttpError(405, 'GET only');
    if (what === 'api/report') return json(req, res, 200, await engine.report(days));
    if (what === 'api/performance') return json(req, res, 200, await engine.performance(days));
    if (what === 'api/funnel') return json(req, res, 200, await engine.funnel(days, funnelSteps(q.getAll('step'))));
    if (what === 'api/export') {
      const kind = q.get('what') ?? '';
      if (!Object.hasOwn(EXPORTS, kind)) throw new HttpError(400, `what must be one of: ${Object.keys(EXPORTS).join(', ')}`);
      const text = EXPORTS[kind](await engine.report(days, true), catalog());
      return void res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${kind}-${days}-days.csv"`, 'cache-control': 'no-store' }).end(text);
    }
    if (what === 'api/heat') return json(req, res, 200, { ...(await engine.heat(page, device)), devices: engine.devices(page) });
    if (what === 'api/exact') return json(req, res, 200, await engine.exact(page, device));
    if (what === 'api/visits') return json(req, res, 200, await engine.latest(60, Number(q.get('before')) || null));
    if (what === 'api/user' || what === 'api/visit') {
      const id = userId(q.get('id'));
      const found = await (what === 'api/user' ? engine.user(id) : engine.visit(id));
      if (!found) throw new HttpError(404, 'not found');
      return json(req, res, 200, found);
    }
    if (what === 'api/about') return json(req, res, 200, { title, demo, keepDays: options.keepDays ?? 30, settings: engine.settings(), catalog: catalog(), size: await engine.size() });
    if (what.startsWith('photo/') && photos) return file(res, photos, what.slice(6));
    return file(res, WEB, what || 'index.html');
  }

  async function file(res, folder, path, fallback) {
    const full = resolve(folder, `./${decodeURIComponent(path)}`);
    if (full !== folder && !full.startsWith(folder + sep)) throw new HttpError(404, 'not found');
    const target = fallback && !extname(full) ? join(folder, fallback) : full;
    const data = await readFile(target).catch(() => {
      throw new HttpError(404, 'not found');
    });
    res.writeHead(200, { 'content-type': TYPES[extname(target)] ?? 'application/octet-stream', 'cache-control': /\.(jpg|png|ttf)$/.test(target) ? 'max-age=3600' : 'no-cache' }).end(data);
  }

  const http = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'), path = url.pathname;
      if (path === '/v1/events/batch') {
        // Lets a web app on another address send events.
        res.setHeader('access-control-allow-origin', '*');
        res.setHeader('access-control-allow-headers', 'content-type, content-encoding, x-project-key, connection');
        res.setHeader('access-control-allow-methods', 'POST');
        if (req.method === 'OPTIONS') return void res.writeHead(204).end();
        if (req.method !== 'POST') throw new HttpError(405, 'POST only');
        return await receive(req, res);
      }
      if (path === '/healthz') return await json(req, res, 200, { ok: true });
      if (path === '/dashboard' || path.startsWith('/dashboard/')) return await dashboard(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'GET only');
      if (!app) throw new HttpError(404, 'not found');
      await file(res, resolve(app), path.slice(1), 'index.html');
    } catch (e) {
      const status = e.status ?? (e instanceof URIError ? 400 : 503); // 5xx tells the SDK to keep the batch and try again
      if (!e.status) console.error(e);
      if (!res.headersSent) await json(req, res, status, { error: e.status ? e.message : 'temporarily unavailable' });
    }
  });
  await new Promise((done, failed) => http.once('error', failed).listen(port, done));
  return {
    engine, port: http.address().port,
    async close() {
      timers.forEach(clearInterval);
      http.closeAllConnections();
      await new Promise((done) => http.close(done));
      await engine.close();
    },
  };
}
