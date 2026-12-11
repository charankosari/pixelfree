// Where everything is stored. The engine only ever needs two ordered lists, so any database
// that can do the following works. To add one, write a file like these and register it below.
//
//   tally   key → n, ms     counters; writes always ADD to what is there
//   docs    key → bytes     everything else; writes replace
//
//   commit({ add: [[key, n, ms]], put: [[key, bytes]], del: [key] })   all of it or nothing
//   get(keys) → Map(key → bytes)
//   docs(from, to, { limit, desc }) → [[key, bytes]]      from <= key < to, in byte order
//   tallies(from, to) → [[key, n, ms]]
//   dropDocs(from, to), dropTallies(from, to), dropZeros()
//   bytes() → size on disk, close()
const KINDS = {
  sqlite: () => import('./sqlite.mjs'),
  file: () => import('./sqlite.mjs'),
  postgres: () => import('./postgres.mjs'),
  postgresql: () => import('./postgres.mjs'),
  mysql: () => import('./mysql.mjs'),
  mariadb: () => import('./mysql.mjs'),
  mongodb: () => import('./mongodb.mjs'),
  'mongodb+srv': () => import('./mongodb.mjs'),
};

/** sqlite:./analytics.db, postgres://…, mysql://…, mongodb://… */
export async function openDb(url) {
  const kind = /^([a-z+]+):/.exec(url)?.[1];
  if (!KINDS[kind]) throw new Error(`Unknown database "${String(url).split(':')[0]}". Use one of: ${Object.keys(KINDS).join(', ')}`);
  const db = await (await KINDS[kind]()).open(url);
  // Lets the engine tell "the database is away" (try again) from "this upload is broken".
  for (const [name, f] of Object.entries(db)) {
    if (typeof f !== 'function') continue;
    db[name] = async (...args) => {
      try {
        return await f(...args);
      } catch (e) {
        e.fromDb = true;
        throw e;
      }
    };
  }
  return Object.assign(db, { kind });
}

/** The range of all keys that start with `prefix`. */
export const under = (prefix) => [prefix, `${prefix}\u{10FFFF}`];
export const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
