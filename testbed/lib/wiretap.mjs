// Wiretap: a small HTTP server that sits between the app and pixelfree ingestion.
// It records every byte the SDK sends (to prove what leaves the phone), validates each batch
// against the protocol schema, can inject network faults, and optionally forwards to the real
// server so you can also check what the server stored.
import { createServer } from 'node:http';
import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const Ajv2020 = require('ajv/dist/2020').default;
const schema = JSON.parse(readFileSync(resolve(here, '../../protocol/schema/batch.v1.schema.json'), 'utf8'));
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);

/**
 * @param {{port?: number, upstream?: string, file: string, log?: (s: string) => void}} opts
 * @returns {Promise<{state: {offline: boolean, failRate: number, run: string|null}, close: () => Promise<void>, port: number}>}
 */
export function startWiretap({ port = 8091, upstream, file, log = () => {} }) {
  const state = { offline: false, failRate: 0, run: null };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');

    if (url.pathname !== '/v1/events/batch' || req.method !== 'POST') {
      // e.g. the android-shop's /healthz request (request_summary demo).
      if (upstream) return forward(req, res, raw, url, false);
      res.writeHead(url.pathname === '/healthz' ? 200 : 404).end(url.pathname === '/healthz' ? 'ok' : '');
      return;
    }

    const rec = {
      at: Date.now(),
      run: state.run,
      gzip: req.headers['content-encoding'] === 'gzip',
      wire_bytes: raw.length,
      project_key_header: req.headers['x-project-key'] ?? null,
    };

    if (state.offline) {
      rec.fault = 'offline';
      append(file, rec);
      req.socket.destroy(); // looks like "no connection" to the app
      return;
    }
    if (state.failRate > 0 && Math.random() < state.failRate) {
      rec.fault = '503';
      rec.batch_id = tryParse(raw, rec.gzip)?.batch_id ?? null;
      append(file, rec);
      res.writeHead(503).end();
      return;
    }

    let text;
    try {
      text = (rec.gzip ? gunzipSync(raw) : raw).toString('utf8');
    } catch {
      rec.error = 'gzip';
      append(file, rec);
      res.writeHead(400).end();
      return;
    }
    rec.text = text; // the exact decompressed payload, for privacy greps
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      rec.error = 'json';
      append(file, rec);
      res.writeHead(400).end();
      return;
    }
    rec.schema_ok = validate(body);
    if (!rec.schema_ok) rec.schema_errors = validate.errors.slice(0, 10).map((e) => `${e.instancePath} ${e.message}`);

    if (upstream) {
      const up = await forward(req, res, raw, url, true);
      rec.status = up.status;
      rec.response = up.body;
    } else {
      const reply = { accepted: body.events?.length ?? 0, rejected: [] };
      rec.status = 202;
      rec.response = reply;
      res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    }
    append(file, rec);
    log(`  wire: batch ${String(body.batch_id).slice(0, 8)} ${body.events?.length} events → ${rec.status}${rec.schema_ok ? '' : ' SCHEMA ERROR'}`);
  });

  async function forward(req, res, raw, url, capture) {
    const headers = {};
    for (const h of ['content-type', 'content-encoding', 'x-project-key', 'authorization']) {
      if (req.headers[h]) headers[h] = req.headers[h];
    }
    try {
      const r = await fetch(upstream.replace(/\/$/, '') + url.pathname + url.search, {
        method: req.method,
        headers,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw,
      });
      const body = Buffer.from(await r.arrayBuffer());
      const pass = {};
      for (const h of ['content-type', 'retry-after']) if (r.headers.get(h)) pass[h] = r.headers.get(h);
      res.writeHead(r.status, pass).end(body);
      return { status: r.status, body: capture ? tryJson(body.toString('utf8')) : undefined };
    } catch (e) {
      res.writeHead(502).end();
      return { status: 502, body: String(e) };
    }
  }

  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '0.0.0.0', () =>
      ok({ state, port, close: () => new Promise((r) => server.close(() => r())) }),
    );
  });
}

function append(file, rec) {
  appendFileSync(file, JSON.stringify(rec) + '\n');
}
function tryJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
function tryParse(raw, gz) {
  try {
    return JSON.parse((gz ? gunzipSync(raw) : raw).toString('utf8'));
  } catch {
    return null;
  }
}
