#!/usr/bin/env node
// Installs the packed npm tarballs into an empty project, the way a user would, and checks they
// really work together: the packaged server starts from its CLI, the packaged core sends to it,
// the server accepts every event and counts them.
//
//   node scripts/smoke-packed.mjs <folder with pixelfree-*.tgz>
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const packs = resolve(process.argv[2] ?? '.');
const tgz = readdirSync(packs).filter((f) => /^pixelfree-.*\.tgz$/.test(f)).map((f) => join(packs, f));
if (tgz.length < 3) throw new Error(`expected core, react-native and server tarballs in ${packs}, found ${tgz.length}`);

const dir = mkdtempSync(join(tmpdir(), 'pixelfree-smoke-'));
writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'smoke', private: true, type: 'module' }));
const win = process.platform === 'win32'; // npm is a .cmd there, run through the shell: quote paths
execFileSync(win ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund', '--silent', ...tgz.map((p) => (win ? `"${p}"` : p))], { cwd: dir, stdio: 'inherit', shell: win });

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

const PORT = 4300 + Math.floor(Math.random() * 500), KEY = 'pk_smoke', endpoint = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, [join(dir, 'node_modules/@pixelfree/server/src/cli.mjs')], {
  cwd: dir, env: { ...process.env, DATABASE_URL: 'sqlite:./smoke.db', PROJECT_KEY: KEY, PORT: String(PORT) }, stdio: ['ignore', 'inherit', 'inherit'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) { up = await fetch(`${endpoint}/healthz`).then((r) => r.ok, () => false); if (!up) await sleep(100); }
  check('server: installed CLI starts', up);

  const { AnalyticsCore, createFetchTransport } = await import(join(dir, 'node_modules/@pixelfree/core/dist/index.mjs').replace(/^([A-Za-z]):/, 'file:///$1:'));
  const replies = [];
  const transport = createFetchTransport({ endpoint, projectKey: KEY });
  const store = new Map();
  const core = new AnalyticsCore(
    { projectKey: KEY, endpoint, appVersion: '1.0.0', flushIntervalMs: 0 },
    {
      transport: async (b) => { const r = await transport(b); replies.push(r.status); return r; },
      storage: { getItem: async (k) => store.get(k) ?? null, setItem: async (k, v) => void store.set(k, v) },
      device: { platform: 'android', osVersion: '15', uiToolkit: 'android_views', formFactor: 'phone' },
      sdk: { name: 'pixelfree-smoke', version: '0.0.0' },
    },
  );
  await core.init();
  core.screen('home'); await core.flush();
  check('core: nothing sent before consent', replies.length === 0);
  core.setConsent({ analytics: true, diagnostics: false, replay: false });
  core.screen('home'); core.screen('product'); core.track('product_viewed', { product_id: '42' }); core.tap('add_to_cart');
  await core.flush();
  check('core -> server: batch accepted', replies.length > 0 && replies.every((s) => s === 202), replies.join(','));
  core.dispose();

  await sleep(2000);
  const report = await fetch(`http://localhost:${PORT}/dashboard/api/report?days=1`).then((r) => r.json());
  check('server: visit counted on the dashboard', report.totals?.visits >= 1, JSON.stringify(report.totals));

  const rnPkg = JSON.parse(readFileSync(join(dir, 'node_modules/@pixelfree/react-native/package.json'), 'utf8'));
  const rnSrc = readFileSync(join(dir, 'node_modules/@pixelfree/react-native/src/client.ts'), 'utf8');
  const reported = /SDK_VERSION = '([^']+)'/.exec(rnSrc)?.[1];
  check('react-native: reports its published version', reported === rnPkg.version, `${reported} vs ${rnPkg.version}`);
  check('react-native: depends on the same core version', rnPkg.dependencies['@pixelfree/core'] === JSON.parse(readFileSync(join(dir, 'node_modules/@pixelfree/core/package.json'), 'utf8')).version);
} finally {
  server.kill();
}
if (failed) { console.error(`${failed} smoke check(s) failed`); process.exit(1); }
console.log('Packed packages work together.');
