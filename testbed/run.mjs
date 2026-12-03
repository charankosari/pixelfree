#!/usr/bin/env node
/**
 * pixelfree testbed: drive a real app on a real device/emulator like a person would, record
 * exactly what was done (the ledger), capture everything the SDK sends (the wire), then verify
 * that pixelfree recorded what really happened — no more, no less.
 *
 *   node testbed/run.mjs --app rn|flutter|android [--mix default|buyer,frustrated,...]
 *                        [--ai 5] [--repeat 1] [--apk path/to/app.apk] [--upstream http://localhost:8090]
 *                        [--server http://localhost:8090 --token dev-admin-token]
 *
 * Every run starts like a brand-new user: the app is freshly installed (--apk) or reset to that
 * state, then goes through onboarding (welcome → privacy choice → Android notification
 * permission dialog → sign up) before shopping. The app must point at the wiretap
 * (default http://10.0.2.2:8091 from the emulator).
 * See testbed/README.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Device, sleep } from './lib/adb.mjs';
import { ACTIONS, APPS, CANARIES, COMMON_ACTIONS, CONSENT, REVOKE, detectScreen, onboardingChoice, screenInfo } from './lib/shop-model.mjs';
import { DEFAULT_MIX, PERSONAS } from './lib/personas.mjs';
import { createAiPersona } from './lib/ai-persona.mjs';
import { startWiretap } from './lib/wiretap.mjs';
import { verifyRun } from './verify.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const appKey = args.app ?? 'rn';
const app = APPS[appKey];
if (!app) die(`--app must be one of ${Object.keys(APPS).join(', ')}`);
const pkg = args.pkg ?? app.pkg;
const seed = Number(args.seed ?? Date.now() % 100000);
const rng = mulberry32(seed);
const device = new Device({ serial: args.serial });
const port = Number(args.port ?? 8091);
const flushWaitMs = Number(args['flush-wait'] ?? 8000);

const scripted = (args.mix ?? 'default') === 'default' ? DEFAULT_MIX : args.mix === 'none' ? [] : args.mix.split(',');
for (const p of scripted) if (!PERSONAS[p]) die(`unknown persona "${p}" (known: ${Object.keys(PERSONAS).join(', ')})`);
const repeat = Number(args.repeat ?? 1);
const aiCount = Number(args.ai ?? 0);
const plan = [...Array(repeat)].flatMap(() => scripted).concat(Array(aiCount).fill('ai'));

const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + `-${appKey}`;
const outDir = resolve(args.out ?? resolve(here, 'runs', runId));
mkdirSync(outDir, { recursive: true });
const wireFile = resolve(outDir, 'wire.jsonl');
writeFileSync(wireFile, '');

const log = (s) => console.log(s);
const tap = await startWiretap({ port, upstream: args.upstream, file: wireFile, log: args.verbose ? log : () => {} });
log(`pixelfree testbed — app=${appKey} pkg=${pkg} seed=${seed} runs=${plan.length}`);
log(`wiretap on :${port}${args.upstream ? ` → ${args.upstream}` : ' (stand-in receiver)'}; output ${outDir}\n`);

const screen = await device.screenSize().catch(() => die('adb: no device. Start an emulator (see testbed/README.md).'));
const ledger = { run_id: runId, app: appKey, toolkit: app.toolkit, pkg, seed, canaries: CANARIES, runs: [] };

for (const [i, name] of plan.entries()) {
  const persona = name === 'ai' ? await createAiPersona({ rng, model: args.model, effort: args.effort, log }) : { name, ...PERSONAS[name] };
  const id = `${String(i + 1).padStart(2, '0')}-${persona.name ?? name}`;
  log(`▶ ${id}: ${persona.about}`);
  try {
    ledger.runs.push(await runPersona(id, persona));
  } catch (e) {
    log(`  ✗ driver error: ${e.message}`);
    ledger.runs.push({ id, persona: name, error: String(e.message) });
  }
  writeFileSync(resolve(outDir, 'ledger.json'), JSON.stringify(ledger, null, 2));
}

tap.state.run = null;
await tap.close();
log('');
const ok = await verifyRun(outDir, { server: args.server, token: args.token ?? 'dev-admin-token', log });
process.exit(ok ? 0 : 1);

// ---------------------------------------------------------------------------------------------

async function runPersona(id, persona) {
  const run = {
    id,
    persona: persona.name ?? id,
    about: persona.about,
    prefs: { consent: persona.consent, notifications: persona.notifications, signUp: persona.signUp },
    consent_choice: null,
    consent: CONSENT.decline, // nothing is allowed until the privacy screen is answered
    expect: persona.expect ?? {},
    network: persona.network ?? {},
    steps: [],
    screens: [],
    started_at: Date.now(),
  };
  const net = persona.network ?? {};
  tap.state.run = id;
  tap.state.failRate = net.failRate ?? 0;
  tap.state.offline = net.offlineFromStep === 0;

  // Brand-new user: fresh install (or identical state), then open it from the launcher.
  await device.forceStop(pkg).catch(() => {});
  if (args.apk) await device.reinstall(pkg, args.apk);
  else await device.resetApp(pkg);
  run.installed_at = Date.now();
  await device.launch(pkg);
  if (!(await waitFor((n) => detectScreen(n), 45000))) {
    throw new Error('app never showed a known screen (installed? pointing at the wiretap?)');
  }

  const ctx = { rng, step: 0, shopStep: 0 };
  const analyticsOn = () => run.consent.analytics && !ctx.revoked;

  for (; ctx.step < (persona.maxSteps ?? 20); ctx.step++) {
    const nodes = await device.nodes();
    let current = detectScreen(nodes);
    if (!current) {
      await sleep(1000);
      current = detectScreen(await device.nodes());
    }
    if (!current) {
      if ((await device.foreground()) !== pkg) {
        run.steps.push({ at: Date.now(), screen: null, action: 'left_app' });
        log('  · app closed (left via back)');
        break;
      }
      run.steps.push({ at: Date.now(), screen: null, action: 'unknown_screen' });
      log('  ? unknown screen; pressing back');
      await device.back();
      await sleep(800);
      continue;
    }
    observe(run, current);
    const info = screenInfo(current);

    const avail = available(current, nodes);
    const firstRun = info.onboarding || info.system;
    const chosen = firstRun && !persona.decidesOnboarding
      ? onboardingChoice(current, avail, run.prefs, ctx)
      : await persona.next(current, avail, ctx);
    const action = chosen ?? avail.find((a) => a.name === 'back');
    if (action.quit) break;
    if (!firstRun) ctx.shopStep++;

    const step = { at: Date.now(), screen: current, action: action.name };
    const sensitive = info.sensitive;
    if (action.back) {
      await device.back();
    } else if (action.revoke) {
      const n = nodes.find((x) => REVOKE.test(x.label));
      await device.tap(n.cx, n.cy);
      ctx.revoked = true;
      run.revoked_at = Date.now();
    } else if (action.scroll) {
      await device.swipe(screen.w / 2, screen.h * 0.7, screen.w / 2, screen.h * 0.35, 350);
      ctx.scrolled = true;
      if (analyticsOn() && !sensitive) step.scroll = action.scrollTarget;
    } else if (action.typeInto) {
      const fields = nodes.filter((n) => n.editable);
      const offset = current === 'payment' ? 0 : 1;
      for (const [k, f] of fields.entries()) {
        await device.tap(f.cx, f.cy);
        await sleep(300);
        await device.type(CANARIES[(k + offset) % CANARIES.length]);
      }
      step.typed = fields.length;
      if (current === 'payment') ctx.typed = true;
      else ctx.typedAccount = true;
      await hideKeyboard();
    } else {
      const n = nodes.find((x) => action.label.test(x.label));
      if (action.rage) {
        await device.rapidTaps(n.cx, n.cy, action.rage);
        ctx.raged = true;
        step.rage = action.rage;
      } else {
        await device.tap(n.cx, n.cy);
      }
      if (action.consent) {
        run.consent = CONSENT[action.consent];
        run.consent_choice = action.consent;
        run.consent_at = Date.now();
        // The session starts on the screen where consent was given (protocol section 5).
        if (run.consent.analytics) observe(run, current, true);
      }
      if (analyticsOn() && !sensitive && !info.system && action.target) step.tap = action.target;
      if (action.custom && analyticsOn()) step.custom = action.custom;
      if (action.error) {
        ctx.errored = true;
        if (run.consent.diagnostics && !ctx.revoked) step.error = true;
      }
      if (action.name === 'allow_notifications') {
        // Android < 13, or already granted: no system dialog, the app records the result itself.
        await sleep(1200);
        if (detectScreen(await device.nodes()) !== 'system_permission' && analyticsOn()) step.custom = 'notifications_permission';
      }
    }
    run.steps.push(step);
    log(`  ${current.padEnd(17)} ${action.name}`);
    await sleep(900);
  }

  // Leave like a user: last screen seen, connection back, app to background (flushes the queue).
  const last = detectScreen(await device.nodes());
  if (last) observe(run, last);
  if (persona.killAndRelaunch) {
    await sleep(1500);
    await device.forceStop(pkg); // killed while events are still queued (offline)
    run.killed_at = Date.now();
    tap.state.offline = false;
    await device.launch(pkg);
    run.relaunched_at = Date.now();
    await sleep(4000);
    const s = detectScreen(await device.nodes());
    if (s) observe(run, s, true);
  }
  tap.state.offline = false;
  await device.home();
  run.backgrounded_at = Date.now();
  await sleep(net.failRate ? 3000 : 0);
  tap.state.failRate = 0; // let retries through so delivery can be checked
  await sleep(flushWaitMs + (net.failRate || net.offlineFromStep !== undefined ? 8000 : 0));
  if (persona.reopenLater) {
    // "Later that day": open the app again (no force-stop: the process may still be cached).
    run.reopened_at = Date.now();
    await device.launch(pkg);
    await sleep(4000);
    const s = detectScreen(await device.nodes());
    if (s) observe(run, s);
    await device.home();
    await sleep(flushWaitMs);
  }
  await device.forceStop(pkg);
  run.ended_at = Date.now();
  log(`  consent=${run.consent_choice ?? 'never answered'} · ${run.steps.length} actions · ${collapseScreens(run)}`);
  tap.state.run = null;
  return run;

  function available(current, nodes) {
    const visible = (re) => nodes.some((n) => re.test(n.label));
    const list = (ACTIONS[current] ?? []).filter((a) => {
      if (a.scroll) return true;
      if (a.typeInto) return nodes.some((n) => n.editable);
      return visible(a.label);
    });
    if (nodes.some((n) => REVOKE.test(n.label))) list.push({ name: 'revoke', revoke: true });
    return [...list, ...COMMON_ACTIONS];
  }

  async function hideKeyboard() {
    const s = await device.sh('dumpsys', 'input_method');
    if (/mInputShown=true|isInputViewShown=true/.test(s)) await device.back();
    await sleep(400);
  }

  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = fn(await device.nodes().catch(() => []));
      if (hit) return hit;
      await sleep(800);
    }
    return null;
  }
}

/** Ground-truth screen sequence; a relaunch always counts as a new visit. */
function observe(run, screenId, force = false) {
  if (screenInfo(screenId).system) return; // OS dialogs are not app screens
  if (force || run.screens.at(-1)?.screen !== screenId) {
    run.screens.push({
      at: Date.now(),
      screen: screenId,
      pre_consent: !run.consent.analytics,
      after_revoke: run.revoked_at !== undefined,
    });
  }
}

function collapseScreens(run) {
  return run.screens.map((s) => s.screen).filter((x, i, a) => x !== a[i - 1]).join('→');
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const next = argv[i + 1];
    out[argv[i].slice(2)] = next === undefined || next.startsWith('--') ? 'true' : (i++, next);
  }
  return out;
}

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function die(msg) {
  console.error(msg);
  process.exit(2);
}
