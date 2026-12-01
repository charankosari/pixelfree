import { describe, expect, it } from 'vitest';
import { AnalyticsCore, type Batch, type KeyValueStorage } from '../src';

function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  const storage: KeyValueStorage = { getItem: async (k) => m.get(k) ?? null, setItem: async (k, v) => void m.set(k, v) };
  return { m, storage };
}

function make(storage: KeyValueStorage, sent: Batch[], opts: { ok?: () => boolean; maxQueueSize?: number } = {}) {
  return new AnalyticsCore(
    { projectKey: 'pk_test_unit', endpoint: 'http://x', appVersion: '1', flushAt: 1000, flushIntervalMs: 0, maxQueueSize: opts.maxQueueSize },
    {
      transport: async (b) => {
        if (opts.ok && !opts.ok()) return { status: 503 };
        sent.push(JSON.parse(JSON.stringify(b)));
        return { status: 202 };
      },
      storage,
      device: { platform: 'android', uiToolkit: 'react_native' },
      sdk: { name: 'test', version: '0' },
      now: () => 1764590400000,
      timers: { setTimeout: () => 0, clearTimeout: () => undefined },
    },
  );
}

const grant = { analytics: true, diagnostics: false, replay: true };

describe('queue persistence', () => {
  it('ignores corrupted stored queue without throwing', async () => {
    const { storage } = mem({ 'pixelfree.queue': '{not json', 'pixelfree.consent': JSON.stringify(grant) });
    const sent: Batch[] = [];
    const core = make(storage, sent);
    await core.init();
    await core.flush();
    expect(sent.flatMap((b) => b.events).map((e) => e.type)).toEqual(['session_start']);
  });

  it('keeps working in memory when storage writes fail', async () => {
    const storage: KeyValueStorage = { getItem: async () => null, setItem: async () => Promise.reject(new Error('disk full')) };
    const sent: Batch[] = [];
    const core = make(storage, sent);
    await core.init();
    core.setConsent(grant);
    core.track('still_works');
    await core.idle();
    await core.flush();
    expect(sent.flatMap((b) => b.events).map((e) => e.type)).toEqual(['session_start', 'custom']);
  });

  it('caps a restored queue to maxQueueSize (oldest dropped)', async () => {
    const { storage } = mem();
    let ok = false;
    const a = make(storage, [], { ok: () => ok });
    await a.init();
    a.setConsent({ analytics: true, diagnostics: false, replay: false });
    for (let i = 0; i < 9; i++) a.track(`e${i}`);
    a.onBackground();
    await a.idle();
    a.dispose();

    ok = true;
    const sent: Batch[] = [];
    const b = make(storage, sent, { maxQueueSize: 3 });
    await b.init();
    await b.flush();
    // 11 stored -> capped to 3 on restore; the new session_start then evicts the oldest again.
    expect(sent.flatMap((x) => x.events).map((e) => e.name ?? e.type)).toEqual(['e8', 'app_background', 'session_start']);
  });

  it('strips coordinates from restored taps when replay was revoked before init', async () => {
    const { storage } = mem();
    const a = make(storage, [], { ok: () => false });
    await a.init();
    a.setConsent(grant);
    a.screen('home');
    a.tap('buy', { x: 0.5, y: 0.5 });
    a.onBackground();
    await a.idle();
    a.dispose();

    const sent: Batch[] = [];
    const b = make(storage, sent);
    b.setConsent({ analytics: true, diagnostics: false, replay: false }); // decided before init resolves
    await b.init();
    await b.flush();
    const tap = sent.flatMap((x) => x.events).find((e) => e.type === 'tap')!;
    expect(tap).toBeDefined();
    expect('x' in tap).toBe(false);
  });
});
