import pg from 'pg';

export async function open(url) {
  const db = new pg.Pool({ connectionString: url, max: 5 });
  db.on('error', (e) => console.error('postgres:', e.message)); // an idle connection was closed; the pool opens a new one
  // COLLATE "C": keys are compared by bytes, whatever language the database is set to.
  await db.query(`
    CREATE TABLE IF NOT EXISTS pf_tally (k text COLLATE "C" PRIMARY KEY, n bigint NOT NULL, ms bigint NOT NULL);
    CREATE TABLE IF NOT EXISTS pf_docs (k text COLLATE "C" PRIMARY KEY, v bytea NOT NULL);
    ALTER TABLE pf_docs ALTER COLUMN v SET STORAGE EXTERNAL;`);
  const col = (rows, i) => rows.map((r) => r[i]);
  return {
    async commit({ add = [], put = [], del = [] }) {
      const c = await db.connect();
      try {
        await c.query('BEGIN');
        if (add.length) await c.query('INSERT INTO pf_tally AS t (k,n,ms) SELECT * FROM unnest($1::text[],$2::bigint[],$3::bigint[]) ON CONFLICT (k) DO UPDATE SET n=t.n+excluded.n, ms=t.ms+excluded.ms', [col(add, 0), col(add, 1), col(add, 2)]);
        if (put.length) await c.query('INSERT INTO pf_docs (k,v) SELECT * FROM unnest($1::text[],$2::bytea[]) ON CONFLICT (k) DO UPDATE SET v=excluded.v', [col(put, 0), col(put, 1)]);
        if (del.length) await c.query('DELETE FROM pf_docs WHERE k = ANY($1)', [del]);
        await c.query('COMMIT');
        c.release();
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        c.release(e);
        throw e;
      }
    },
    get: async (keys) => new Map((await db.query('SELECT k, v FROM pf_docs WHERE k = ANY($1)', [keys])).rows.map((r) => [r.k, r.v])),
    docs: async (from, to, { limit = null, desc } = {}) => (await db.query(`SELECT k, v FROM pf_docs WHERE k>=$1 AND k<$2 ORDER BY k ${desc ? 'DESC' : ''} LIMIT $3`, [from, to, limit])).rows.map((r) => [r.k, r.v]),
    tallies: async (from, to) => (await db.query('SELECT k, n, ms FROM pf_tally WHERE k>=$1 AND k<$2', [from, to])).rows.map((r) => [r.k, Number(r.n), Number(r.ms)]),
    dropDocs: async (from, to) => void (await db.query('DELETE FROM pf_docs WHERE k>=$1 AND k<$2', [from, to])),
    dropTallies: async (from, to) => void (await db.query('DELETE FROM pf_tally WHERE k>=$1 AND k<$2', [from, to])),
    dropZeros: async () => void (await db.query('DELETE FROM pf_tally WHERE n=0 AND ms=0')),
    bytes: async () => Number((await db.query("SELECT pg_total_relation_size('pf_tally') + pg_total_relation_size('pf_docs') b")).rows[0].b),
    close: () => db.end(),
  };
}
