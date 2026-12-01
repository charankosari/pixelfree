import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createFetchTransport, type Batch } from '../src';

const batch = (n: number) =>
  ({ protocol_version: 1, project_key: 'pk_test_unit', events: Array.from({ length: n }, (_, i) => ({ name: `event_${i}` })) }) as unknown as Batch;

function capture() {
  const calls: { headers: Record<string, string>; body: unknown }[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls.push({ headers: init.headers as Record<string, string>, body: init.body });
    return new Response(null, { status: 202 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe('fetch transport', () => {
  it('gzips large bodies when a compressor is provided', async () => {
    const { calls, fetchImpl } = capture();
    const t = createFetchTransport({ endpoint: 'http://x', projectKey: 'pk_test_unit', fetch: fetchImpl, compress: (d) => gzipSync(d) });
    expect((await t(batch(100))).status).toBe(202);
    expect(calls[0]!.headers['Content-Encoding']).toBe('gzip');
    const round = JSON.parse(gunzipSync(calls[0]!.body as Uint8Array).toString('utf8'));
    expect(round.events).toHaveLength(100);
  });

  it('sends small bodies uncompressed', async () => {
    const { calls, fetchImpl } = capture();
    const t = createFetchTransport({ endpoint: 'http://x', projectKey: 'pk_test_unit', fetch: fetchImpl, compress: (d) => gzipSync(d) });
    await t(batch(1));
    expect(calls[0]!.headers['Content-Encoding']).toBeUndefined();
    expect(typeof calls[0]!.body).toBe('string');
  });

  it('falls back to plain JSON when compression throws', async () => {
    const { calls, fetchImpl } = capture();
    const t = createFetchTransport({
      endpoint: 'http://x', projectKey: 'pk_test_unit', fetch: fetchImpl,
      compress: () => { throw new Error('boom'); },
    });
    await t(batch(100));
    expect(calls[0]!.headers['Content-Encoding']).toBeUndefined();
  });

  it('maps network failures to status 0', async () => {
    const t = createFetchTransport({ endpoint: 'http://x', projectKey: 'pk_test_unit', fetch: (async () => { throw new Error('offline'); }) as unknown as typeof fetch });
    expect((await t(batch(1))).status).toBe(0);
  });
});
