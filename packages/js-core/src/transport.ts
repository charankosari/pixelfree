import type { Batch, Transport, TransportResult } from './types';

export interface FetchTransportOptions {
  endpoint: string;
  projectKey: string;
  /** Defaults to global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  /**
   * Optional gzip implementation (platforms without a built-in compressor pass one in,
   * e.g. fflate's `gzipSync`). Bodies smaller than `compressMinBytes` are sent as-is.
   */
  compress?: (data: Uint8Array) => Uint8Array;
  compressMinBytes?: number;
}

function utf8(s: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
  // Hermes without TextEncoder: encode via encodeURIComponent.
  const bin = unescape(encodeURIComponent(s));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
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
      const json = JSON.stringify(batch);
      // `Connection: close`: no pooled-socket reuse, which can hang after a network change
      // (React Native's fetch is OkHttp/NSURLSession). Browsers ignore this header.
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Project-Key': opts.projectKey,
        Connection: 'close',
      };
      let body: string | Uint8Array = json;
      if (opts.compress && json.length >= (opts.compressMinBytes ?? 1024)) {
        try {
          body = opts.compress(utf8(json));
          headers['Content-Encoding'] = 'gzip';
        } catch {
          body = json; // never lose a batch because compression failed
        }
      }
      const res = await f(url, {
        method: 'POST',
        headers,
        body: body as BodyInit,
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
