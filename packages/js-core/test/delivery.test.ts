import { describe, expect, it } from 'vitest';
import { AnalyticsCore, parseRetryAfter, type Batch, type KeyValueStorage, type TransportResult } from '../src';

function setup(opts: { responses?: TransportResult[]; storage?: KeyValueStorage; flushAt?: number; sendOnBackground?: boolean } = {}) {
  let clock = 1764590400000;
  const sent: Batch[] = [];
  const responses = [...(opts.responses ?? [])];
  const timers: { fn: () => void; ms: number }[] = [];
  const store = new Map<string, string>();
  const storage: KeyValueStorage = opts.storage ?? {
    getItem: async (k) => store.get(k) ?? null,
    setItem: async (k, v) => void store.set(k, v),
  };
  const core = new AnalyticsCore(
    { projectKey: 'pk_test_unit', endpoint: 'http://x', appVersion: '1.0.0', flushAt: opts.flushAt ?? 1000, flushIntervalMs: 0, sendOnBackground: opts.sendOnBackground },
    {
      transport: async (b) => {
        sent.push(JSON.parse(JSON.stringify(b)));
        return responses.shift() ?? { status: 202 };
      },
      storage,
      device: { platform: 'ios', uiToolkit: 'react_native' },
      sdk: { name: 'test', version: '0' },
      now: () => clock,
      random: () => 1,
      timers: { setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: () => undefined },
    },
  );
  return { core, sent, timers, store, advance: (ms: number) => (clock += ms) };
}

const grant = { analytics: true, diagnostics: true, replay: false };

describe('delivery', () => {
  it('401 drops the batch and pauses sending', async () => {
    const { core, sent } = setup({ responses: [{ status: 401 }] });
    await core.init();
    core.setConsent(grant);
    await core.flush();
    core.track('after_pause');
    await core.flush();
    expect(sent).toHaveLength(1);
    expect(core.queueSize()).toBe(1);
  });

  it('413 splits the batch in half and retries', async () => {
    const { core, sent } = setup({ responses: [{ status: 413 }] });
    await core.init();
    core.setConsent(grant);
    for (let i = 0; i < 6; i++) core.track('e');
    await core.flush();
    expect(sent.map((b) => b.events.length)).toEqual([7, 3, 4]) // halved once, limit resets after success;
    expect(core.queueSize()).toBe(0);
  });

  it('429 honours Retry-After even on explicit flush', async () => {
    const { core, sent, advance } = setup({ responses: [{ status: 429, retryAfterMs: 10000 }] });
    await core.init();
    core.setConsent(grant);
    await core.flush();
    await core.flush();
    expect(sent).toHaveLength(1);
    advance(10000);
    await core.flush();
    expect(sent).toHaveLength(2);
    expect(core.queueSize()).toBe(0);
  });

  it('5xx keeps the same batch_id and schedules exponential backoff', async () => {
    const { core, sent, timers } = setup({ responses: [{ status: 500 }, { status: 503 }] });
    await core.init();
    core.setConsent(grant);
    await core.flush();
    await core.flush();
    await core.flush();
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((b) => b.batch_id)).size).toBe(1);
    // 1000 ms timers include the queue-persist debounce; the backoff sequence is 1000 then 2000.
    const ms = timers.map((t) => t.ms);
    expect(ms.filter((m) => m !== 1000)).toEqual([2000]);
    expect(ms.indexOf(2000)).toBeGreaterThan(ms.indexOf(1000));
  });

  it('automatic flush is suppressed during backoff', async () => {
    const { core, sent } = setup({ responses: [{ status: 500 }], flushAt: 1 });
    await core.init();
    core.setConsent(grant);
    await core.idle();
    core.track('x');
    await core.idle();
    expect(sent).toHaveLength(1);
  });

  it('backgrounding sends now even inside backoff (back online after an offline spell)', async () => {
    const { core, sent } = setup({ responses: [{ status: 503 }, { status: 202 }, { status: 202 }], flushAt: 1 });
    await core.init();
    core.setConsent(grant);
    await core.idle();
    expect(sent).toHaveLength(1); // failed → backoff
    core.track('x');
    await core.idle();
    expect(sent).toHaveLength(1); // automatic trigger waits
    core.onBackground();
    await core.idle();
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(sent[1]!.batch_id).toBe(sent[0]!.batch_id); // same batch retried
    expect(core.queueSize()).toBe(0);
  });

  it('reopening the app after a failed upload retries immediately', async () => {
    const { core, sent } = setup({ responses: [{ status: 503 }, { status: 202 }, { status: 202 }] });
    await core.init();
    core.setConsent(grant);
    core.onBackground(); // offline: fails
    await core.idle();
    expect(sent).toHaveLength(1);
    core.onForeground();
    await core.idle();
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(sent[1]!.batch_id).toBe(sent[0]!.batch_id);
  });

  it('persists consent and anon id across restarts', async () => {
    const a = setup();
    await a.core.init();
    a.core.setConsent(grant);
    await new Promise((r) => setTimeout(r, 0));
    const anon = a.core.getAnonId();
    expect(anon).toBeTruthy();

    const storage: KeyValueStorage = { getItem: async (k) => a.store.get(k) ?? null, setItem: async () => undefined };
    const b = setup({ storage });
    await b.core.init();
    expect(b.core.getConsent()).toEqual(grant);
    expect(b.core.getAnonId()).toBe(anon);
    await b.core.flush();
    expect(b.sent[0]!.events[0]!.type).toBe('session_start');
  });

  it('consent set before init() wins over stored consent', async () => {
    const storage: KeyValueStorage = {
      getItem: async (k) => (k === 'pixelfree.consent' ? JSON.stringify(grant) : null),
      setItem: async () => undefined,
    };
    const { core } = setup({ storage });
    core.setConsent({ analytics: false, diagnostics: false, replay: false });
    await core.init();
    expect(core.getConsent().analytics).toBe(false);
  });

  it('never throws into host code', async () => {
    const { core } = setup();
    await core.init();
    core.setConsent(grant);
    expect(() => core.track(undefined as never, { a: Symbol('x') } as never)).not.toThrow();
    expect(() => core.screen(null as never)).not.toThrow();
    expect(core.stats.droppedInvalid).toBe(2);
  });
});

describe('parseRetryAfter', () => {
  it('parses seconds and ignores junk', () => {
    expect(parseRetryAfter('30')).toBe(30000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
});

describe('closing the app', () => {
  const types = (b: Batch) => b.events.map((e) => e.type);

  it('sendOnBackground: false only saves; coming back sends', async () => {
    const { core, sent } = setup({ sendOnBackground: false, flushAt: 1 });
    await core.init();
    core.setConsent(grant);
    await core.idle();
    sent.length = 0;
    core.onBackground();
    core.track('late'); // must not trigger a send either
    await core.idle();
    expect(sent).toHaveLength(0);
    core.onForeground();
    await core.idle();
    expect(sent.flatMap(types)).toEqual(['app_background', 'custom', 'app_foreground']);
  });

  it('what was saved is sent once on the next start, in one upload', async () => {
    const store = new Map<string, string>();
    const storage: KeyValueStorage = { getItem: async (k) => store.get(k) ?? null, setItem: async (k, v) => void store.set(k, v) };
    const first = setup({ sendOnBackground: false, storage });
    await first.core.init();
    first.core.setConsent(grant);
    first.core.track('bought');
    first.core.onBackground();
    await first.core.idle();
    first.core.dispose(); // swiped away
    expect(first.sent).toHaveLength(0);

    const second = setup({ sendOnBackground: false, storage });
    await second.core.init();
    await second.core.idle();
    expect(second.sent.map(types)).toEqual([['session_start', 'custom', 'app_background', 'session_start']]);

    const third = setup({ sendOnBackground: false, storage });
    await third.core.init();
    await third.core.idle();
    expect(third.sent).toHaveLength(0);
  });

  it('events captured during an upload wait for the next one', async () => {
    const { core, sent } = setup({ flushAt: 2 });
    await core.init();
    core.setConsent(grant);
    core.track('a'); // reaches flushAt: the upload starts now
    core.track('b');
    await core.idle();
    expect(sent.map((b) => b.events.length)).toEqual([2]);
    expect(core.queueSize()).toBe(1);
  });
});
