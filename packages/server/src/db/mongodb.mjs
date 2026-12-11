// Works on a single MongoDB server too, where transactions do not exist. Instead, a commit is
// first written down whole in pf_journal and then carried out. Each counter remembers the last
// commit it was part of, so a commit cut short by a crash is repeated at the next start
// without counting anything twice.
import { Binary, MongoClient } from 'mongodb';
import { chunks } from './index.mjs';

export async function open(url) {
  const client = new MongoClient(url, { writeConcern: { w: 'majority', journal: true } });
  await client.connect();
  const db = client.db(); // the one named in the url
  const tally = db.collection('pf_tally'), docs = db.collection('pf_docs'), journal = db.collection('pf_journal');
  const bytes = (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v.buffer.buffer, v.buffer.byteOffset, v.length()));

  async function carryOut({ b, add, put, del }) {
    for (const part of chunks(add, 1000)) {
      try {
        await tally.bulkWrite(part.map(([k, n, ms]) => ({ updateOne: { filter: { _id: k, b: { $lt: b } }, update: { $inc: { n, ms }, $set: { b } }, upsert: true } })), { ordered: false });
      } catch (e) {
        // 11000: the counter is there but already has this commit, so adding it again was refused.
        const errors = e.writeErrors ? [e.writeErrors].flat() : [e];
        if (!errors.every((x) => x.code === 11000)) throw e;
      }
    }
    for (const part of chunks(put, 500)) await docs.bulkWrite(part.map(([k, v]) => ({ replaceOne: { filter: { _id: k }, replacement: { v }, upsert: true } })), { ordered: false });
    if (del.length) await docs.deleteMany({ _id: { $in: del } });
    await journal.replaceOne({ _id: 1 }, { b, done: true });
  }

  const last = await journal.findOne({ _id: 1 });
  let b = last?.b ?? 0, unfinished = last && !last.done ? last : null;
  /** Also before every read: what was promised must be visible. */
  const finishLast = async () => {
    if (!unfinished) return;
    await carryOut(unfinished);
    unfinished = null;
  };
  await finishLast();
  return {
    async commit({ add = [], put = [], del = [] }) {
      await finishLast();
      const next = { _id: 1, b: ++b, add, put: put.map(([k, v]) => [k, new Binary(v)]), del };
      await journal.replaceOne({ _id: 1 }, next, { upsert: true });
      unfinished = next; // from here on it counts as saved
      await finishLast();
    },
    get: async (keys) => (await finishLast(), new Map((await docs.find({ _id: { $in: keys } }).toArray()).map((r) => [r._id, bytes(r.v)]))),
    docs: async (from, to, { limit = 0, desc } = {}) => (await finishLast(), (await docs.find({ _id: { $gte: from, $lt: to } }).sort({ _id: desc ? -1 : 1 }).limit(limit).toArray()).map((r) => [r._id, bytes(r.v)])),
    tallies: async (from, to) => (await finishLast(), (await tally.find({ _id: { $gte: from, $lt: to } }).toArray()).map((r) => [r._id, r.n, r.ms])),
    dropDocs: async (from, to) => void (await docs.deleteMany({ _id: { $gte: from, $lt: to } })),
    dropTallies: async (from, to) => void (await tally.deleteMany({ _id: { $gte: from, $lt: to } })),
    dropZeros: async () => void (await tally.deleteMany({ n: 0, ms: 0 })),
    bytes: async () => (await Promise.all(['pf_tally', 'pf_docs'].map((c) => db.command({ collStats: c }).then((s) => s.storageSize + s.totalIndexSize, () => 0)))).reduce((x, y) => x + y, 0),
    close: () => client.close(),
  };
}
