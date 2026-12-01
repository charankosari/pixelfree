import type { Batch, Transport, TransportResult } from './types';

export interface FetchTransportOptions {
  endpoint: string;
  projectKey: string;
  /** Defaults to global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** HTTPS JSON transport. Gzip is left to platform bindings that have a compressor. */
export function createFetchTransport(opts: FetchTransportOptions): Transport {
  const url = opts.endpoint.replace(/\/+$/, '') + '/v1/events/batch';
  const timeoutMs = opts.timeoutMs ?? 15000;
  return async (batch: Batch): Promise<TransportResult> => {
    const f = opts.fetch ?? fetch;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
    try {
      const res = await f(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Project-Key': opts.projectKey },
        body: JSON.stringify(batch),
        signal: ctrl?.signal,
      });
      return { status: res.status, retryAfterMs: parseRetryAfter(res.headers.get('retry-after')) };
    } catch {
      return { status: 0 };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

export function parseRetryAfter(v: string | null): number | undefined {
  if (!v) return undefined;
  const secs = Number(v);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const date = Date.parse(v);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
