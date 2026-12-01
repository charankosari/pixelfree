import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Batch } from '@pixelfree/core';

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
  Dimensions: { get: () => ({ width: 400, height: 800 }) },
  Platform: { OS: 'android', Version: 35, constants: { Release: '15' }, isTV: false },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => undefined },
}));

const { Pixelfree } = await import('../src/client');

const flushPromises = () => new Promise((r) => setTimeout(r, 0));

async function setup() {
  const sent: Batch[] = [];
  const store = new Map<string, string>();
  const pf = new Pixelfree({
    projectKey: 'pk_test_unit',
    endpoint: 'http://x',
    appVersion: '1',
    flushIntervalMs: 0,
    captureErrors: false,
    transport: async (b) => {
      sent.push(JSON.parse(JSON.stringify(b)));
      return { status: 202 };
    },
    storage: { getItem: async (k) => store.get(k) ?? null, setItem: async (k, v) => void store.set(k, v) },
  });
  await pf.ready;
  pf.setConsent({ analytics: true, diagnostics: false, replay: true });
  pf.screen('home');
  const taps = async () => {
    await pf.flush();
    return sent.flatMap((b) => b.events).filter((e) => e.type === 'tap');
  };
  return { pf, taps };
}

/** A fake host view whose measure() reports page coordinates. */
const view = (x: number, y: number, w: number, h: number) => ({
  measure: (cb: (...a: number[]) => void) => cb(0, 0, w, h, x, y),
});

describe('auto-captured taps (protocol §4c)', () => {
  beforeEach(() => vi.useRealTimers());

  it('falls back to a coarse grid cell outside registered components', async () => {
    const { pf, taps } = await setup();
    pf.onRootTouchStart(130, 700, 1);
    pf.onRootTouchEnd(132, 702);
    const [t] = await taps();
    // x = 132/400 = 0.33 -> col 2; y = 702/800 = 0.8775 -> row 14
    expect(t).toMatchObject({ target_id: 'auto:c2r14', screen_id: 'home', x: 0.33, y: 0.8775 });
  });

  it('resolves the smallest registered component containing the point', async () => {
    const { pf, taps } = await setup();
    pf.registerLayoutNode('home', 'product_card_1', 'card', { current: view(16, 100, 368, 300) });
    pf.registerLayoutNode('home', 'wishlist', 'button', { current: view(300, 120, 60, 40) });
    pf.onRootTouchStart(320, 140, 1);
    await flushPromises(); // measurements resolve before release, as on a device
    pf.onRootTouchEnd(320, 140);
    pf.onRootTouchStart(100, 300, 1);
    await flushPromises();
    pf.onRootTouchEnd(100, 300);
    expect((await taps()).map((t) => t.target_id)).toEqual(['wishlist', 'product_card_1']);
  });

  it('resolves from the cached boxes when touch-time measurement is too slow (real devices)', async () => {
    const { pf, taps } = await setup();
    let slow = false;
    const wishlist = {
      // Like a busy bridge on a device: once "slow", measure never answers before release.
      measure: (cb: (...a: number[]) => void) => {
        if (!slow) cb(0, 0, 368, 40, 16, 600);
      },
    };
    pf.registerLayoutNode('home', 'wishlist', 'button', { current: wishlist });
    await new Promise((r) => setTimeout(r, 350)); // debounced background measurement fills the cache
    slow = true;
    pf.onRootTouchStart(200, 620, 1);
    pf.onRootTouchEnd(200, 620);
    expect((await taps()).map((t) => t.target_id)).toEqual(['wishlist']);
  });

  it('ignores drags, long presses and multi-touch', async () => {
    const { pf, taps } = await setup();
    pf.onRootTouchStart(100, 100, 1);
    pf.onRootTouchEnd(100, 140); // moved 40 dp: a scroll
    vi.useFakeTimers({ now: Date.now() });
    pf.onRootTouchStart(100, 100, 1);
    vi.advanceTimersByTime(700);
    pf.onRootTouchEnd(100, 100); // long press
    vi.useRealTimers();
    pf.onRootTouchStart(100, 100, 2);
    pf.onRootTouchEnd(100, 100); // pinch
    expect(await taps()).toEqual([]);
  });

  it('never double counts a tap owned by a TrackedPressable', async () => {
    const { pf, taps } = await setup();
    pf.onRootTouchStart(200, 400, 1);
    pf.markExplicitPress(); // Pressable onPressIn during the same touch
    pf.tapFromEvent('add_to_cart', { nativeEvent: { pageX: 200, pageY: 400 } } as never);
    pf.onRootTouchEnd(200, 400);
    expect((await taps()).map((t) => t.target_id)).toEqual(['add_to_cart']);
  });

  it('records nothing without analytics consent', async () => {
    const { pf, taps } = await setup();
    pf.setConsent({ analytics: false, diagnostics: false, replay: false });
    pf.onRootTouchStart(10, 10, 1);
    pf.onRootTouchEnd(10, 10);
    expect(await taps()).toEqual([]);
  });

  it('can be switched off', async () => {
    const pf = new Pixelfree({
      projectKey: 'pk_test_unit', endpoint: 'http://x', appVersion: '1', autocaptureTaps: false, captureErrors: false,
      transport: async () => ({ status: 202 }), storage: { getItem: async () => null, setItem: async () => undefined },
    });
    expect(pf.autocaptureTaps).toBe(false);
  });
});
