// One file, no server to run. Built into Node.
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export async function open(url) {
  const path = url.replace(/^(sqlite|file):(\/\/)?/, '');
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS pf_tally (k TEXT PRIMARY KEY, n INTEGER NOT NULL, ms INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS pf_docs (k TEXT PRIMARY KEY, v BLOB NOT NULL);`);
  const add = db.prepare('INSERT INTO pf_tally (k,n,ms) VALUES (?,?,?) ON CONFLICT (k) DO UPDATE SET n=n+excluded.n, ms=ms+excluded.ms');
  const put = db.prepare('INSERT INTO pf_docs (k,v) VALUES (?,?) ON CONFLICT (k) DO UPDATE SET v=excluded.v');
  const del = db.prepare('DELETE FROM pf_docs WHERE k=?');
  const one = db.prepare('SELECT v FROM pf_docs WHERE k=?');
  const range = (sql) => ({ up: db.prepare(`${sql} ORDER BY k LIMIT ?`), down: db.prepare(`${sql} ORDER BY k DESC LIMIT ?`) });
  const docs = range('SELECT k, v FROM pf_docs WHERE k>=? AND k<?');
  const tallies = db.prepare('SELECT k, n, ms FROM pf_tally WHERE k>=? AND k<?');
  return {
    commit(c) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [k, n, ms] of c.add ?? []) add.run(k, n, ms);
        for (const [k, v] of c.put ?? []) put.run(k, v);
        for (const k of c.del ?? []) del.run(k);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    get(keys) {
      const out = new Map();
      for (const k of keys) {
        const row = one.get(k);
        if (row) out.set(k, Buffer.from(row.v));
      }
      return out;
    },
    docs: (from, to, { limit = -1, desc } = {}) => (desc ? docs.down : docs.up).all(from, to, limit).map((r) => [r.k, Buffer.from(r.v)]),
    tallies: (from, to) => tallies.all(from, to).map((r) => [r.k, r.n, r.ms]),
    dropDocs: (from, to) => void db.prepare('DELETE FROM pf_docs WHERE k>=? AND k<?').run(from, to),
    dropTallies: (from, to) => void db.prepare('DELETE FROM pf_tally WHERE k>=? AND k<?').run(from, to),
    dropZeros: () => void db.exec('DELETE FROM pf_tally WHERE n=0 AND ms=0'),
    bytes: () => { const p = (x) => Object.values(db.prepare(`PRAGMA ${x}`).get())[0]; return (p('page_count') - p('freelist_count')) * p('page_size') },
    close: () => db.close(),
  };
}
