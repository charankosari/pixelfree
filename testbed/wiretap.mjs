#!/usr/bin/env node
/**
 * Run the wiretap on its own, e.g. while you use the app by hand on your phone:
 *   node testbed/wiretap.mjs [--port 8091] [--upstream http://localhost:8090] [--out wire.jsonl]
 *   [--fail-rate 0.3] [--offline]
 * Every batch is logged (decompressed) and schema-checked; with --upstream it is forwarded.
 */
import { resolve } from 'node:path';
import { startWiretap } from './lib/wiretap.mjs';

const a = process.argv.slice(2);
const opt = (k, d) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] : d);
const file = resolve(opt('out', 'wire.jsonl'));
const tap = await startWiretap({ port: Number(opt('port', 8091)), upstream: opt('upstream'), file, log: console.log });
tap.state.failRate = Number(opt('fail-rate', 0));
tap.state.offline = a.includes('--offline');
tap.state.run = 'manual';
console.log(`wiretap on :${tap.port}${opt('upstream') ? ` → ${opt('upstream')}` : ' (stand-in receiver)'}, logging to ${file}`);
