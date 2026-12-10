// Gives the local backend a temporary public https URL (Cloudflare quick tunnel, no account).
// The URL changes on every start and is written to .local/tunnel-url.txt.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const local = resolve(dirname(fileURLToPath(import.meta.url)), '../.local');
mkdirSync(local, { recursive: true });
const port = process.env.PORT ?? '4100';

async function binary() {
  if (spawnSync('cloudflared', ['--version']).status === 0) return 'cloudflared';
  const exe = join(local, 'cloudflared.exe');
  if (existsSync(exe)) return exe;
  if (process.platform !== 'win32') throw new Error('Install cloudflared first: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
  console.log('Downloading cloudflared from github.com/cloudflare …');
  const r = await fetch('https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe');
  if (!r.ok) throw new Error(`download failed: HTTP ${r.status}`);
  writeFileSync(exe + '.part', Buffer.from(await r.arrayBuffer()));
  renameSync(exe + '.part', exe);
  return exe;
}

const urlFile = join(local, 'tunnel-url.txt');
rmSync(urlFile, { force: true });
const child = spawn(await binary(), ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
let url = null;
let log = '';
const onData = (d) => {
  log += d;
  const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log);
  if (m && !url) {
    url = m[0];
    writeFileSync(urlFile, url);
    console.log(`Public URL: ${url}`);
  }
};
child.stdout.on('data', onData);
child.stderr.on('data', onData);
child.on('exit', (code) => {
  if (!url) console.error(log);
  rmSync(urlFile, { force: true });
  process.exit(code ?? 1);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill());
