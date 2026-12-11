// MySQL 8 and MariaDB.
import mysql from 'mysql2/promise';
import { chunks } from './index.mjs';

/** One statement must fit in max_allowed_packet, so large blobs travel in smaller groups. */
function* groups(rows, limit = 4 << 20) {
  let group = [], size = 0;
  for (const r of rows) {
    if (group.length && (size + r[1].length * 2 > limit || group.length >= 1000)) {
      yield group;
      group = [];
      size = 0;
    }
    group.push(r);
    size += r[1].length * 2 + 200;
  }
  if (group.length) yield group;
}

export async function open(url) {
  const db = mysql.createPool({ uri: url.replace(/^mariadb:/, 'mysql:'), connectionLimit: 5, supportBigNumbers: true });
  // VARBINARY: keys are compared by bytes, not by language rules that treat "a" and "A" as equal.
  await db.query('CREATE TABLE IF NOT EXISTS pf_tally (k VARBINARY(700) PRIMARY KEY, n BIGINT NOT NULL, ms BIGINT NOT NULL) ENGINE=InnoDB');
  await db.query('CREATE TABLE IF NOT EXISTS pf_docs (k VARBINARY(700) PRIMARY KEY, v LONGBLOB NOT NULL) ENGINE=InnoDB');
  const key = (k) => Buffer.from(k);
  const rows = async (sql, args) => (await db.query(sql, args))[0];
  return {
    async commit({ add = [], put = [], del = [] }) {
      const c = await db.getConnection();
      try {
        await c.beginTransaction();
        for (const part of chunks(add, 1000)) await c.query('INSERT INTO pf_tally (k,n,ms) VALUES ? ON DUPLICATE KEY UPDATE n=n+VALUES(n), ms=ms+VALUES(ms)', [part.map(([k, n, ms]) => [key(k), n, ms])]);
        for (const part of groups(put)) await c.query('INSERT INTO pf_docs (k,v) VALUES ? ON DUPLICATE KEY UPDATE v=VALUES(v)', [part.map(([k, v]) => [key(k), v])]);
        for (const part of chunks(del, 1000)) await c.query('DELETE FROM pf_docs WHERE k IN (?)', [part.map(key)]);
        await c.commit();
        c.release();
      } catch (e) {
        c.destroy(); // also undoes the transaction
        throw e;
      }
    },
    async get(keys) {
      const out = new Map();
      for (const part of chunks(keys, 1000)) for (const r of await rows('SELECT k, v FROM pf_docs WHERE k IN (?)', [part.map(key)])) out.set(r.k.toString(), r.v);
      return out;
    },
    docs: async (from, to, { limit, desc } = {}) => (await rows(`SELECT k, v FROM pf_docs WHERE k>=? AND k<? ORDER BY k ${desc ? 'DESC' : ''} ${limit ? 'LIMIT ?' : ''}`, [key(from), key(to), ...(limit ? [limit] : [])])).map((r) => [r.k.toString(), r.v]),
    tallies: async (from, to) => (await rows('SELECT k, n, ms FROM pf_tally WHERE k>=? AND k<?', [key(from), key(to)])).map((r) => [r.k.toString(), Number(r.n), Number(r.ms)]),
    dropDocs: async (from, to) => void (await rows('DELETE FROM pf_docs WHERE k>=? AND k<?', [key(from), key(to)])),
    dropTallies: async (from, to) => void (await rows('DELETE FROM pf_tally WHERE k>=? AND k<?', [key(from), key(to)])),
    dropZeros: async () => void (await rows('DELETE FROM pf_tally WHERE n=0 AND ms=0')),
    bytes: async () => Number((await rows("SELECT SUM(data_length + index_length) b FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('pf_tally','pf_docs')"))[0].b ?? 0),
    close: () => db.end(),
  };
}
