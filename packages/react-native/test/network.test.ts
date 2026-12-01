import { describe, expect, it, vi } from 'vitest';
import type { Batch } from '@pixelfree/core';

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
  Dimensions: { get: () => ({ width: 400, height: 800 }) },
  Platform: { OS: 'android', Version: 35, constants: { Release: '15' }, isTV: false },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => undefined },
}));

/** Minimal XHR stand-in: `send` completes asynchronously with a preset status. */
class FakeXhr {
  static nextStatus = 200;
  status = 0;
  private listeners: (() => void)[] = [];
  open(_m: string, _u: string) {}
  send() {
    setTimeout(() => {
      this.status = FakeXhr.nextStatus;
      this.listeners.forEach((l) => l());
    }, 5);
  }
  addEventListener(_t: string, cb: () => void) {
    this.listeners.push(cb);
  }
}
(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXhr;

const { Pixelfree } = await import('../src/client');

async function request(method: string, url: string, status: number) {
  FakeXhr.nextStatus = status;
  const x = new (globalThis as unknown as { XMLHttpRequest: new () => FakeXhr }).XMLHttpRequest();
  x.open(method, url);
  x.send();
  await new Promise((r) => setTimeout(r, 15));
}

describe('XHR request summaries (protocol §4d)', () => {
  it('summarizes allowlisted hosts only, never the SDK endpoint, and unpatches on destroy', async () => {
    const sent: Batch[] = [];
    const pf = new Pixelfree({
      projectKey: 'pk_test_unit', endpoint: 'https://api.shop.com/analytics/', appVersion: '1', flushIntervalMs: 0, captureErrors: false,
      networkHosts: ['api.shop.com'],
      transport: async (b) => { sent.push(JSON.parse(JSON.stringify(b))); return { status: 202 }; },
      storage: { getItem: async () => null, setItem: async () => undefined },
    });
    await pf.ready;
    pf.setConsent({ analytics: false, diagnostics: true, replay: false });

    await request('get', 'https://api.shop.com/v1/orders/42?token=secret', 201);
    await request('POST', 'https://other.com/collect', 200); // not allowlisted
    await request('POST', 'https://api.shop.com/analytics/v1/events/batch', 202); // our own upload
    await request('GET', 'https://api.shop.com/v1/items', 0); // network error

    await pf.core.flush();
    const patchedOpen = FakeXhr.prototype.open;
    pf.destroy();
    expect(FakeXhr.prototype.open).not.toBe(patchedOpen); // original restored
    const req = sent.flatMap((b) => b.events).filter((e) => e.type === 'request_summary');
    expect(req.map((e) => [e.method, e.host, e.route, e.status_class])).toEqual([
      ['GET', 'api.shop.com', '/v1/orders/:id', 2],
      ['GET', 'api.shop.com', '/v1/items', 0],
    ]);
    expect(JSON.stringify(sent)).not.toContain('secret');
  });

  it('does not patch XHR when no hosts are configured', async () => {
    const before = FakeXhr.prototype.send;
    const pf = new Pixelfree({
      projectKey: 'pk_test_unit', endpoint: 'http://x', appVersion: '1', captureErrors: false,
      transport: async () => ({ status: 202 }), storage: { getItem: async () => null, setItem: async () => undefined },
    });
    expect(FakeXhr.prototype.send).toBe(before);
    pf.destroy();
  });
});
