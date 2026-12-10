// Private Postgres just for this demo: own data folder (.local/pgdata), port 55432, reachable
// from this PC only. Does not touch any Postgres service already installed here.
//   node scripts/db.mjs start | stop | status
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const local = resolve(dirname(fileURLToPath(import.meta.url)), '../.local');
const data = join(local, 'pgdata');
const PORT = '55432';

function findBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  const root = 'C:/Program Files/PostgreSQL';
  if (process.platform === 'win32' && existsSync(root)) {
    const v = readdirSync(root).sort((a, b) => Number(b) - Number(a)).find((d) => existsSync(join(root, d, 'bin/initdb.exe')));
    if (v) return join(root, v, 'bin');
  }
  return ''; // use PATH
}
const bin = findBin();
// stdio 'ignore' for start: the server would otherwise inherit our pipe and keep it open.
const run = (tool, args, stdio = 'inherit') => execFileSync(bin ? join(bin, tool) : tool, args, { stdio });
const running = () => {
  try {
    run('pg_ctl', ['-D', data, 'status'], 'ignore');
    return true;
  } catch {
    return false;
  }
};

const cmd = process.argv[2] ?? 'start';
if (cmd === 'start') {
  mkdirSync(local, { recursive: true });
  if (!existsSync(join(data, 'PG_VERSION'))) {
    run('initdb', ['-D', data, '-U', 'shop', '-A', 'trust', '-E', 'UTF8', '--locale=C'], 'ignore');
  }
  if (!running()) run('pg_ctl', ['-D', data, '-l', join(local, 'postgres.log'), '-w', '-o', `-p ${PORT} -c listen_addresses=127.0.0.1`, 'start'], 'ignore');
  console.log(`Postgres ready: postgres://shop@127.0.0.1:${PORT}/postgres`);
} else if (cmd === 'stop') {
  if (running()) run('pg_ctl', ['-D', data, '-m', 'fast', 'stop']);
} else {
  console.log(running() ? 'running' : 'stopped');
}
