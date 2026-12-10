/**
 * Runs protocol/fixtures/conformance/scenarios.v1.json against AnalyticsCore.
 * The rules implemented here are defined in protocol/fixtures/conformance/README.md.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import { AnalyticsCore, type AnalyticsConfig, type Batch, type KeyValueStorage } from '../src';

interface Step {
  op: string;
  [k: string]: unknown;
}
interface Scenario {
  name: string;
  config: Partial<AnalyticsConfig>;
  steps: Step[];
  expect: {
    events: Record<string, unknown>[];
    batch_sizes?: number[];
    envelope?: Record<string, unknown>;
  };
}

const scenarios: Scenario[] = ['scenarios.v1.json', 'scenarios.v1_1.json'].flatMap((f) =>
  JSON.parse(readFileSync(resolve(__dirname, '../../../protocol/fixtures/conformance', f), 'utf8')),
);

const schema = JSON.parse(
  readFileSync(resolve(__dirname, '../../../protocol/schema/batch.v1.schema.json'), 'utf8'),
);
const validateBatch = new Ajv2020({ allErrors: true, strict: false }).compile(schema);

const START = 1764590400000;

function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => {
      m.set(k, v);
    },
  };
}

async function run(s: Scenario) {
  let clock = START;
  let networkOk = true;
  const accepted: Batch[] = [];
  const storage = memoryStorage();
  const create = () => new AnalyticsCore(
    {
      projectKey: 'pk_test_conformance',
      endpoint: 'http://test.invalid',
      appVersion: '1.0.0',
      flushAt: 1000,
      maxQueueSize: 1000,
      sessionTimeoutMs: 1800000,
      sensitiveScreens: [],
      networkHosts: [],
      ...s.config,
      flushIntervalMs: 0,
    },
    {
      transport: async (b) => {
        if (!networkOk) return { status: 503 };
        accepted.push(JSON.parse(JSON.stringify(b)));
        return { status: 202 };
      },
      storage,
      device: { platform: 'android', osVersion: '15', uiToolkit: 'react_native', formFactor: 'phone' },
      sdk: { name: 'pixelfree-js-core', version: '0.0.0-test' },
      now: () => clock,
      timers: { setTimeout: () => 0, clearTimeout: () => undefined },
    },
  );
  let core = create();
  await core.init();

  for (const st of s.steps) {
    switch (st.op) {
      case 'set_consent':
        core.setConsent({ analytics: !!st.analytics, diagnostics: !!st.diagnostics, replay: !!st.replay });
        break;
      case 'screen':
        core.screen(st.screen_id as string, st.layout_id ? { layoutId: st.layout_id as string } : undefined);
        break;
      case 'tap':
        core.tap(st.target_id as string, st.x === undefined ? undefined : { x: st.x as number, y: st.y as number, node: st.node as string, nx: st.nx as number, ny: st.ny as number, tree_hash: st.tree_hash as string });
        break;
      case 'scroll':
        core.scroll(st.target_id as string, st.max_offset_y as number, st.duration_ms as number);
        break;
      case 'track':
        core.track(st.name as string, st.props as never);
        break;
      case 'error':
        core.captureError(st.error_type as string, st.handled as boolean);
        break;
      case 'background':
        core.onBackground();
        break;
      case 'foreground':
        core.onForeground();
        break;
      case 'advance_time':
        clock += st.ms as number;
        break;
      case 'network':
        networkOk = st.mode === 'ok';
        break;
      case 'flush':
        await core.flush();
        break;
      case 'reset':
        core.reset();
        break;
      case 'layout':
        core.layout(st.viewport as never, st.nodes as never);
        break;
      case 'tree':
        core.screenTree(st.viewport as never, st.nodes as never);
        break;
      case 'scroll_sample':
        core.scrollSample(st.screen_id as string, st.node as string, st.started_at as number, st.samples as never);
        break;
      case 'request':
        core.request(st.method as string, st.url as string, st.status as number, st.duration_ms as number);
        break;
      case 'startup':
        core.startup(st.duration_ms as number, st.start_kind as 'cold' | 'warm');
        break;
      case 'frames':
        core.frames(st.frames as number, st.slow_frames as number, st.frozen_frames as number, st.duration_ms as number);
        break;
      case 'restart':
        // Process death: no flush, no persist-on-exit; only what is already in storage survives.
        await core.idle();
        core.dispose();
        core = create();
        await core.init();
        break;
      default:
        throw new Error(`unknown op ${st.op}`);
    }
    await core.idle();
  }
  networkOk = true;
  await core.flush();
  core.dispose();
  return accepted;
}

function partialMatch(actual: unknown, expected: unknown, path: string): void {
  if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
    expect(actual, path).toBeTypeOf('object');
    for (const [k, v] of Object.entries(expected)) {
      if (k.startsWith('$')) continue;
      const a = (actual as Record<string, unknown>)[k];
      if (v === '$absent') expect(Object.prototype.hasOwnProperty.call(actual, k), `${path}.${k} should be absent`).toBe(false);
      else partialMatch(a, v, `${path}.${k}`);
    }
  } else {
    expect(actual, path).toEqual(expected);
  }
}

function checkLabels(values: string[], labels: (string | undefined)[], what: string): void {
  const byLabel = new Map<string, string>();
  labels.forEach((label, i) => {
    if (!label) return;
    const v = values[i]!;
    const seen = byLabel.get(label);
    if (seen) expect(v, `${what} label ${label} (event ${i})`).toBe(seen);
    else {
      for (const [other, ov] of byLabel) expect(v, `${what} label ${label} must differ from ${other}`).not.toBe(ov);
      byLabel.set(label, v);
    }
  });
}

describe('protocol conformance v1', () => {
  for (const s of scenarios) {
    it(s.name, async () => {
      const batches = await run(s);
      const events = batches.flatMap((b) => b.events);
      const anons = batches.flatMap((b) => b.events.map(() => b.anon_id));

      expect(events.map((e) => `${e.type}:${e.seq}`), 'delivered events').toHaveLength(s.expect.events.length);
      s.expect.events.forEach((exp, i) => partialMatch(events[i], exp, `events[${i}]`));
      expect(new Set(events.map((e) => e.id)).size, 'duplicate event ids').toBe(events.length);
      checkLabels(events.map((e) => e.session_id), s.expect.events.map((e) => e.$session as string | undefined), 'session');
      checkLabels(anons, s.expect.events.map((e) => e.$anon as string | undefined), 'anon');
      if (s.expect.batch_sizes) expect(batches.map((b) => b.events.length)).toEqual(s.expect.batch_sizes);
      if (s.expect.envelope) batches.forEach((b, i) => partialMatch(b, s.expect.envelope, `batch[${i}]`));
      for (const b of batches) {
        const ok = validateBatch(b);
        expect(ok, `batch violates JSON schema: ${JSON.stringify(validateBatch.errors)}`).toBe(true);
      }
    });
  }
});
