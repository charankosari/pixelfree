#!/usr/bin/env node
/**
 * Compares what the bot really did (ledger.json) with what the SDK sent (wire.jsonl) and,
 * optionally, with what the server stored (admin API). Writes report.md + report.json.
 *
 *   node testbed/verify.mjs testbed/runs/<run-dir> [--server http://localhost:8090 --token dev-admin-token]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Text that is on screen in the shop apps. None of it may ever appear in a payload
// (pixelfree never captures text), only ids like "add_to_cart".
const UI_TEXT = ['Welcome to Pixelfree', 'Get order updates', 'Create your account', 'Full name', 'Save for later', 'Your cart', 'Continue to payment', 'Order confirmed', 'Help us improve', 'Product 3', 'Card number', 'Name on card'];
const CLOCK_SLACK_MS = 2000;

export async function verifyRun(dir, { server, token = 'dev-admin-token', log = console.log } = {}) {
  const ledger = JSON.parse(readFileSync(resolve(dir, 'ledger.json'), 'utf8'));
  const wire = readFileSync(resolve(dir, 'wire.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const results = [];
  const global = [];
  const check = (list, name, pass, detail = '', severity = 'fail') => list.push({ name, pass: !!pass, detail, severity });

  // ---- whole-wire checks ------------------------------------------------------------------
  const delivered = wire.filter((r) => r.text);
  check(global, 'every batch matches protocol schema v1', delivered.every((r) => r.schema_ok),
    delivered.filter((r) => !r.schema_ok).map((r) => r.schema_errors?.join('; ')).join(' | '));
  for (const c of ledger.canaries) {
    const hits = delivered.filter((r) => r.text.includes(c)).length;
    check(global, `typed text "${c.slice(0, 12)}…" never leaves the device`, hits === 0, hits ? `found in ${hits} batches` : '');
  }
  const leaked = UI_TEXT.filter((t) => delivered.some((r) => r.text.includes(t)));
  check(global, 'no on-screen text in payloads', leaked.length === 0, leaked.join(', '));
  const kinds = new Set(delivered.map((r) => r.gzip));
  check(global, 'payload compression used', kinds.has(true), kinds.has(true) ? '' : 'no gzip batches seen', 'warn');

  // ---- per persona run --------------------------------------------------------------------
  for (const run of ledger.runs) {
    const checks = [];
    const recs = wire.filter((r) => r.run === run.id);
    if (run.error) {
      check(checks, 'driver finished the scenario', false, run.error);
      results.push({ run, checks });
      continue;
    }
    const ok202 = recs.filter((r) => r.text && r.status >= 200 && r.status < 300);
    const batches = ok202.map((r) => JSON.parse(r.text));
    const all = batches.flatMap((b) => b.events.map((e) => ({ ...e, _anon: b.anon_id, _batch: b.batch_id })));
    const byId = new Map();
    let dupes = 0;
    for (const e of all) (byId.has(e.id) ? dupes++ : byId.set(e.id, e));
    const events = [...byId.values()].sort((a, b) => (a.session_id === b.session_id ? a.seq - b.seq : a.ts - b.ts));
    const faults = recs.filter((r) => r.fault).length;
    run._events = events;

    if (!run.consent.analytics && !run.consent.diagnostics) {
      check(checks, `${run.consent_choice ? 'declined' : 'never answered'} privacy screen → nothing sent at all`, recs.length === 0, `${recs.length} requests, ${events.length} events`);
      results.push({ run, checks, stats: { events: events.length, batches: recs.length } });
      continue;
    }

    check(checks, 'events reached the server', events.length > 0, `${events.length} events in ${batches.length} batches`);
    if (faults) check(checks, `survived ${faults} failed uploads`, true, 'faults injected by wiretap', 'info');
    check(checks, 'no batch re-sent after it was accepted', dupes === 0, dupes ? `${dupes} duplicate event ids (server dedups them)` : '', 'warn');
    const anons = new Set(batches.map((b) => b.anon_id));
    check(checks, 'one anonymous id per install', anons.size === 1, `${anons.size} anon_ids`);

    // Sequence continuity per session: a gap = an event the device created but never delivered.
    const sessions = groupBy(events, (e) => e.session_id);
    const gaps = [];
    for (const [sid, evs] of sessions) {
      const seqs = evs.map((e) => e.seq).sort((a, b) => a - b);
      for (let i = 0; i < seqs.length; i++) if (seqs[i] !== i + 1) { gaps.push(`${sid.slice(0, 8)}: expected seq ${i + 1}, got ${seqs[i]}`); break; }
    }
    const lossy = run.expect.nothingAfterRevoke; // revoking purges queued events by design
    check(checks, 'no lost events (seq has no gaps)', gaps.length === 0 || lossy, gaps.join('; '), lossy ? 'info' : 'fail');
    const expectSessions = run.relaunched_at ? 2 : 1;
    check(checks, 'session count', sessions.size === expectSessions || (lossy && sessions.size <= 1), `${sessions.size} (expected ${expectSessions})`, 'warn');

    const cutoff = run.revoked_at ?? Infinity;
    const live = events.filter((e) => e.ts <= cutoff + CLOCK_SLACK_MS);

    // Screens: what the bot saw, in order, vs screen_view events.
    const want = collapse(run.screens.filter((s) => !s.after_revoke && !s.pre_consent).map((s) => s.screen));
    const got = collapse(live.filter((e) => e.type === 'screen_view').map((e) => e.screen_id));
    if (lossy) {
      check(checks, 'screen journey matches (until revoke)', isPrefix(got, want), `saw ${want.join('→')} | got ${got.join('→')}`);
    } else {
      check(checks, 'screen journey matches exactly', eq(got, want), `saw ${want.join('→')} | got ${got.join('→')}`);
    }

    // Taps.
    const taps = live.filter((e) => e.type === 'tap');
    const expectedTaps = run.steps.filter((s) => s.tap);
    const missing = [];
    for (const s of expectedTaps) {
      const n = taps.filter((t) => t.target_id === s.tap).length;
      const need = s.rage ? 3 : expectedTaps.filter((x) => x.tap === s.tap).length;
      if (n < need) missing.push(`${s.tap} (${n}/${need})`);
    }
    check(checks, 'every real tap recorded with the right target', missing.length === 0,
      missing.length ? `missing: ${[...new Set(missing)].join(', ')}${lossy ? ' (unsent events are purged on revoke, by design)' : ''}` : `${taps.length} taps`,
      lossy ? 'info' : 'fail');
    const autoGrid = taps.filter((t) => t.target_id.startsWith('auto:')).length;
    check(checks, 'taps resolved to named targets', autoGrid <= Math.max(1, taps.length * 0.2), `${autoGrid}/${taps.length} fell back to grid cells`, 'warn');
    const sensTaps = events.filter((e) => e.screen_id === 'payment' && ['tap', 'scroll_summary', 'layout_keyframe'].includes(e.type));
    const visitedPayment = run.screens.some((s) => s.screen === 'payment');
    if (visitedPayment) {
      check(checks, 'sensitive screen: no taps/scrolls/layout recorded', sensTaps.length === 0, sensTaps.map((e) => e.type).join(', '));
      const pv = events.find((e) => e.type === 'screen_view' && e.screen_id === 'payment');
      check(checks, 'sensitive screen_view flagged sensitive:true', !pv || pv.sensitive === true, pv ? '' : 'no payment screen_view');
    }
    if (run.steps.some((s) => s.rage)) {
      const w = taps.filter((t) => t.target_id === 'wishlist').map((t) => t.ts).sort();
      const burst = w.length >= 3 && w.some((t, i) => i >= 2 && t - w[i - 2] <= 1500);
      check(checks, 'rage burst visible (≥3 taps within 1.5 s)', burst, `${w.length} wishlist taps`);
    }

    // Replay consent.
    const withXY = taps.filter((t) => t.x !== undefined || t.y !== undefined);
    const replayEvents = events.filter((e) => e.purpose === 'replay');
    if (run.consent.replay) {
      check(checks, 'replay on: taps carry x/y in 0..1', taps.length === 0 || withXY.length === taps.length,
        `${withXY.length}/${taps.length}`, 'fail');
      const framed = new Set(replayEvents.map((e) => e.screen_id));
      // The privacy screen is left right as consent is given, so it may never get a keyframe.
      const visited = new Set(want.filter((s) => s !== 'payment' && s !== 'privacy'));
      const missingFrames = [...visited].filter((s) => !framed.has(s));
      check(checks, 'wireframe keyframe for every visited screen', missingFrames.length === 0, missingFrames.join(', '), 'warn');
    } else {
      check(checks, 'replay off: no x/y on taps', withXY.length === 0, `${withXY.length} taps with coordinates`);
      check(checks, 'replay off: no layout keyframes', replayEvents.length === 0, `${replayEvents.length} replay events`);
    }

    // Custom events and errors.
    for (const name of new Set(run.steps.filter((s) => s.custom).map((s) => s.custom))) {
      const want = run.steps.filter((s) => s.custom === name).length;
      const got = live.filter((e) => e.type === 'custom' && e.name === name).length;
      check(checks, `custom event "${name}" counted exactly`, got === want || (lossy && got <= want), `${got}/${want}`);
    }
    const wantErr = run.steps.filter((s) => s.error).length;
    const gotErr = live.filter((e) => e.type === 'error_summary').length;
    if (wantErr || gotErr) check(checks, 'handled error reported (type only)', gotErr === wantErr && live.filter((e) => e.type === 'error_summary').every((e) => !('message' in e)), `${gotErr}/${wantErr}`);
    if (run.steps.some((s) => s.scroll)) {
      const sc = live.filter((e) => e.type === 'scroll_summary').length;
      check(checks, 'scrolls summarised', sc > 0, `${sc} scroll_summary`, 'warn');
    }
    if (run.expect.nothingAfterRevoke) {
      const after = events.filter((e) => e.ts > cutoff + CLOCK_SLACK_MS);
      check(checks, 'revoked → nothing recorded afterwards', after.length === 0, after.map((e) => e.type).join(', '));
    }
    if (run.reopened_at) {
      const early = recs.filter((r) => r.text && r.status === 202 && r.at < run.reopened_at).length;
      check(checks, 'delivered as soon as the network was back (before the app was reopened)', early > 0,
        early ? `${early} batches before reopening` : 'nothing sent until the next app launch: queued events wait out the retry backoff even after backgrounding',
        'warn');
    }
    if (run.expect.lossless) {
      check(checks, 'network trouble → everything still delivered', gaps.length === 0 && eq(got, want), 'see seq/journey checks');
    }

    // Server cross-check: did the server store exactly what was accepted?
    if (server) {
      for (const [sid, evs] of sessions) {
        const rejected = new Set();
        for (const r of ok202) {
          const b = JSON.parse(r.text);
          for (const rej of r.response?.rejected ?? []) rejected.add(b.events[rej.index]?.id);
        }
        const res = await admin(server, token, `/projects/{pid}/sessions/${sid}/events`);
        const stored = new Set((res?.events ?? []).map((e) => e.id));
        const sent = evs.filter((e) => !rejected.has(e.id));
        const lost = sent.filter((e) => !stored.has(e.id));
        check(checks, `server stored session ${sid.slice(0, 8)} exactly once`, lost.length === 0 && stored.size === sent.length,
          `${stored.size} stored / ${sent.length} accepted${rejected.size ? `, ${rejected.size} rejected by server` : ''}`);
        if (rejected.size) check(checks, 'server rejected some events', false, [...rejected].join(', '), 'warn');
      }
    }
    results.push({ run, checks, stats: { events: events.length, batches: batches.length, faults, sessions: sessions.size } });
  }

  // ---- report -----------------------------------------------------------------------------
  const md = [];
  const fails = [];
  md.push(`# pixelfree testbed report — ${ledger.run_id}`, '', `app: **${ledger.app}** (${ledger.pkg}), seed ${ledger.seed}`, '');
  md.push('## Whole run', '', ...global.map(line), '');
  for (const { run, checks, stats } of results) {
    md.push(`## ${run.id} — ${run.about ?? ''}`, '');
    if (stats) md.push(`consent: ${run.consent_choice ?? 'none'} · notifications: ${run.prefs?.notifications ?? 'ai'} · ${stats.events} events · ${stats.batches} batches${stats.faults ? ` · ${stats.faults} faults` : ''}`, '');
    md.push(...checks.map(line), '');
    for (const c of checks) if (!c.pass && c.severity === 'fail') fails.push(`${run.id}: ${c.name}`);
  }
  for (const c of global) if (!c.pass && c.severity === 'fail') fails.push(`all: ${c.name}`);
  md.push(`## Verdict: ${fails.length ? `❌ ${fails.length} failing checks` : '✅ all checks passed'}`, '', ...fails.map((f) => `- ${f}`));
  writeFileSync(resolve(dir, 'report.md'), md.join('\n') + '\n');
  writeFileSync(resolve(dir, 'report.json'), JSON.stringify({ global, results: results.map((r) => ({ id: r.run.id, checks: r.checks, stats: r.stats })), fails }, null, 2));

  log(md.join('\n'));
  log(`\nreport: ${resolve(dir, 'report.md')}`);
  return fails.length === 0;

  async function admin(base, tok, path) {
    if (!admin.pid) {
      const p = await get(`${base}/v1/admin/projects`, tok);
      admin.pid = (p?.projects ?? p ?? []).find?.((x) => x.public_key === 'pk_demo_local' || x.key === 'pk_demo_local')?.id ?? (p?.projects ?? p)?.[0]?.id;
    }
    return get(`${base}/v1/admin${path.replace('{pid}', admin.pid)}`, tok);
  }
}

const line = (c) => `- ${c.pass ? '✅' : c.severity === 'fail' ? '❌' : c.severity === 'warn' ? '⚠️' : 'ℹ️'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`;

async function get(url, token) {
  try {
    const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    return r.ok ? r.json() : null;
  } catch {
    return null;
  }
}
function groupBy(arr, f) {
  const m = new Map();
  for (const x of arr) m.set(f(x), [...(m.get(f(x)) ?? []), x]);
  return m;
}
const collapse = (a) => a.filter((x, i) => x !== a[i - 1]);
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const isPrefix = (a, b) => a.length <= b.length && a.every((x, i) => x === b[i]);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node testbed/verify.mjs <run-dir> [--server URL --token TOKEN]');
    process.exit(2);
  }
  const a = process.argv.slice(3);
  const opt = (k) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] : undefined);
  const ok = await verifyRun(dir, { server: opt('server'), token: opt('token') ?? 'dev-admin-token' });
  process.exit(ok ? 0 : 1);
}
