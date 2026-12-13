import fs from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
const root = path.resolve(import.meta.dirname, '../protocol');
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(JSON.parse(fs.readFileSync(path.join(root, 'schema/batch.v1.schema.json'), 'utf8')));
let bad = 0;
for (const kind of ['valid', 'invalid']) {
  const dir = path.join(root, 'fixtures/ingestion', kind);
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const fx = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    const ok = validate(fx.batch);
    if (kind === "invalid" && fx.expect?.rejected?.length) { const evs = fx.batch.events ?? []; const rej = evs.map((e, i) => (validate({ ...fx.batch, events: [e] }) ? -1 : i)).filter((i) => i >= 0); if (JSON.stringify(rej) !== JSON.stringify(fx.expect.rejected)) { bad++; console.log("FAIL rejected", f, rej, fx.expect.rejected); } continue; }
    if ((kind === 'valid') !== ok && kind === 'valid') { bad++; console.log('FAIL', kind, f, JSON.stringify(validate.errors).slice(0, 300)); }
  }
}
console.log('fixtures checked, unexpected:', bad);
if (bad) process.exitCode = 1;
