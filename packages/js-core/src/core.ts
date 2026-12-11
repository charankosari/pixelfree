import { uuidv4 } from './ids';
import { hostAllowed, hostOf, normalizeMethod, templateRoute } from './network';
import { treeHash } from './tree';
import { isIdent, validateEvent, validateProps, validateTreeNodes, validateViewport } from './validate';
import {
  NO_CONSENT,
  type AnalyticsConfig,
  type AnalyticsEvent,
  type Batch,
  type Consent,
  type CoreDeps,
  type LayoutNode,
  type Props,
  type Viewport,
  type Purpose,
  type SdkStats,
  type Timers,
  type TransportResult,
  type TreeHit,
  type TreeNode,
} from './types';

const KEY_CONSENT = 'pixelfree.consent';
const KEY_ANON = 'pixelfree.anon_id';
const KEY_QUEUE = 'pixelfree.queue';
const QUEUE_FORMAT = 1;
const PERSIST_DEBOUNCE_MS = 1000;
const PROTOCOL_MAX_BATCH = 500;
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const DEFAULT_RETRY_AFTER_MS = 60 * 1000;

interface QueueEntry {
  event: AnalyticsEvent;
  /** Identity the event was captured under; batches never mix identities. */
  anonId: string;
}

interface PendingBatch {
  batchId: string;
  anonId: string;
  ids: Set<string>;
}

/** On-disk queue format (protocol §7.6). */
interface StoredQueue {
  v: number;
  entries: { e: AnalyticsEvent; a: string }[];
  pending?: { b: string; a: string; ids: string[] } | null;
}

type EventInput = Omit<AnalyticsEvent, 'id' | 'session_id' | 'seq' | 'ts' | 'purpose'> & { ts?: number };

/** Everything on a tap that says where it landed; only kept with replay consent. */
function stripPosition(e: AnalyticsEvent): void {
  delete e.x;
  delete e.y;
  delete e.node;
  delete e.nx;
  delete e.ny;
  delete e.tree_hash;
}

const defaultTimers: Timers = {
  setTimeout(fn, ms) {
    const h = setTimeout(fn, ms) as unknown as { unref?: () => void };
    h?.unref?.();
    return h;
  },
  clearTimeout(h) {
    clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

/**
 * Platform-independent SDK engine: consent, sessions, validation, queue and
 * delivery. Framework bindings (React Native, web, …) only translate platform
 * signals into calls on this class. Behaviour is specified by
 * protocol/README.md and verified by protocol/fixtures/conformance.
 */
export class AnalyticsCore {
  readonly stats: SdkStats = { droppedInvalid: 0, droppedOverflow: 0, droppedRejected: 0, sentBatches: 0 };

  private readonly cfg: {
    projectKey: string;
    endpoint: string;
    appVersion: string;
    appBuild?: string;
    flushAt: number;
    flushIntervalMs: number;
    sendOnBackground: boolean;
    maxQueueSize: number;
    maxBatchSize: number;
    sessionTimeoutMs: number;
    debug: boolean;
  };
  private readonly sensitive: Set<string>;
  private readonly networkHosts: string[];
  private readonly now: () => number;
  private readonly uuid: () => string;
  private readonly timers: Timers;
  private readonly random: () => number;

  private initialized = false;
  private pendingConsent: Consent | null = null;
  private consent: Consent = { ...NO_CONSENT };
  private anonId: string | null = null;
  private session: { id: string; seq: number } | null = null;
  private currentScreen: string | null = null;
  private currentLayout: string | undefined;
  private lastEmittedScreen: string | null = null;
  /** Last keyframe signature per screen, valid only within `layoutSession`. */
  private lastKeyframe = new Map<string, string>();
  private layoutSession: string | null = null;
  /** Hash of the last screen tree per screen, valid only within `treeSession`. */
  private lastTree = new Map<string, string>();
  private treeSession: string | null = null;
  private fgAnchor: number;
  private backgroundAt: number | null = null;

  private queue: QueueEntry[] = [];
  private pending: PendingBatch | null = null;
  private inflight: Promise<void> | null = null;
  private paused = false;
  private disposed = false;
  private batchLimit: number;
  private backoffAttempt = 0;
  private rerunLifecycle = false;
  private backoffUntil = 0;
  private notBefore = 0;
  private retryTimer: unknown = null;
  private intervalTimer: unknown = null;
  private persistTimer: unknown = null;
  private writeChain: Promise<void> = Promise.resolve();
  private writesInFlight = 0;

  constructor(config: AnalyticsConfig, private readonly deps: CoreDeps) {
    this.cfg = {
      projectKey: config.projectKey,
      endpoint: config.endpoint,
      appVersion: config.appVersion,
      appBuild: config.appBuild,
      flushAt: Math.max(1, config.flushAt ?? 200),
      flushIntervalMs: Math.max(0, config.flushIntervalMs ?? 60000),
      sendOnBackground: config.sendOnBackground !== false,
      maxQueueSize: Math.max(1, config.maxQueueSize ?? 1000),
      maxBatchSize: Math.min(PROTOCOL_MAX_BATCH, Math.max(1, config.maxBatchSize ?? PROTOCOL_MAX_BATCH)),
      sessionTimeoutMs: config.sessionTimeoutMs ?? 30 * 60 * 1000,
      debug: !!config.debug,
    };
    this.sensitive = new Set(config.sensitiveScreens ?? []);
    this.networkHosts = [...(config.networkHosts ?? [])];
    this.now = deps.now ?? (() => Date.now());
    this.uuid = deps.uuid ?? uuidv4;
    this.timers = deps.timers ?? defaultTimers;
    this.random = deps.random ?? Math.random;
    this.batchLimit = this.cfg.maxBatchSize;
    this.fgAnchor = this.now();
  }

  // ───────────────────────── lifecycle ─────────────────────────

  /** Loads persisted consent and identity. Calls made before this resolves are buffered (consent) or dropped (events). */
  async init(): Promise<void> {
    if (this.initialized) return;
    let stored: Consent | null = null;
    let storedQueue: StoredQueue | null = null;
    try {
      const [rawConsent, rawAnon, rawQueue] = await Promise.all([
        this.deps.storage.getItem(KEY_CONSENT),
        this.deps.storage.getItem(KEY_ANON),
        this.deps.storage.getItem(KEY_QUEUE),
      ]);
      // Parsed independently: a corrupted queue must never cost the user's consent decision.
      try {
        storedQueue = rawQueue ? (JSON.parse(rawQueue) as StoredQueue) : null;
      } catch (err) {
        this.log('stored queue unreadable; discarded', err);
      }
      if (rawAnon) this.anonId = rawAnon;
      if (rawConsent) {
        const c = JSON.parse(rawConsent) as Partial<Consent>;
        stored = { analytics: !!c.analytics, diagnostics: !!c.diagnostics, replay: !!c.replay };
      }
    } catch (err) {
      this.log('storage read failed', err);
    }
    this.initialized = true;
    const next = this.pendingConsent ?? stored;
    this.pendingConsent = null;
    // Restore unsent events first so they stay ahead of anything captured now.
    if (storedQueue) this.restoreQueue(storedQueue, next ?? NO_CONSENT);
    const restored = this.queue.length > 0;
    if (next) this.applyConsent(next, next !== stored);
    // Left over from the last time the app was used: send now, together with this start.
    if (restored) this.kick(true);
  }

  private restoreQueue(stored: StoredQueue, consent: Consent): void {
    if (!stored || stored.v !== QUEUE_FORMAT || !Array.isArray(stored.entries)) return;
    const replay = consent.analytics && consent.replay;
    let dropped = 0;
    for (const item of stored.entries) {
      const e = item?.e;
      if (!e || typeof item.a !== 'string' || typeof e.id !== 'string') {
        dropped++;
        continue;
      }
      const allowed =
        e.purpose === 'diagnostics' ? consent.diagnostics : e.purpose === 'replay' ? replay : consent.analytics;
      if (!allowed) {
        dropped++;
        continue;
      }
      if (!replay) {
        stripPosition(e);
      }
      this.queue.push({ event: e, anonId: item.a });
    }
    while (this.queue.length > this.cfg.maxQueueSize) {
      this.queue.shift();
      this.stats.droppedOverflow++;
    }
    const p = stored.pending;
    if (p && typeof p.b === 'string' && Array.isArray(p.ids)) {
      const ids = new Set(p.ids.filter((id) => this.queue.some((q) => q.event.id === id)));
      if (ids.size > 0) this.pending = { batchId: p.b, anonId: p.a, ids };
    }
    if (dropped > 0) this.persistQueue(true);
  }

  /** Stops timers. Does not flush or persist (a process kill does neither). */
  dispose(): void {
    this.disposed = true;
    this.clearTimer('retryTimer');
    this.clearTimer('intervalTimer');
    this.clearTimer('persistTimer');
  }

  // ───────────────────────── public API ─────────────────────────

  setConsent(consent: Consent): void {
    this.safe(() => {
      const c = { analytics: !!consent.analytics, diagnostics: !!consent.diagnostics, replay: !!consent.replay };
      if (!this.initialized) {
        this.pendingConsent = c;
        return;
      }
      this.applyConsent(c, true);
    });
  }

  getConsent(): Consent {
    return { ...this.consent };
  }

  getAnonId(): string | null {
    return this.anonId;
  }

  /** Current screen id (in memory only; set by `screen()`). */
  getCurrentScreen(): string | null {
    return this.currentScreen;
  }

  getSessionId(): string | null {
    return this.session?.id ?? null;
  }

  screen(screenId: string, opts?: { layoutId?: string }): void {
    this.safe(() => {
      const layoutId = opts?.layoutId;
      if (!isIdent(screenId) || (layoutId !== undefined && !isIdent(layoutId))) {
        this.dropInvalid('screen', screenId);
        return;
      }
      this.currentScreen = screenId;
      this.currentLayout = layoutId;
      if (this.consent.analytics) this.emitScreenView();
    });
  }

  tap(targetId: string, coords?: { x?: number; y?: number } & Partial<TreeHit>): void {
    this.safe(() => {
      if (!this.consent.analytics || this.onSensitiveScreen()) return;
      this.emit({ type: 'tap', target_id: targetId, x: coords?.x, y: coords?.y, node: coords?.node, nx: coords?.nx, ny: coords?.ny, tree_hash: coords?.tree_hash }, 'analytics');
    });
  }

  scroll(targetId: string, maxOffsetY: number, durationMs: number): void {
    this.safe(() => {
      if (!this.consent.analytics || this.onSensitiveScreen()) return;
      const duration = Number.isFinite(durationMs) ? Math.round(durationMs) : durationMs;
      this.emit({ type: 'scroll_summary', target_id: targetId, max_offset_y: maxOffsetY, duration_ms: duration }, 'analytics');
    });
  }

  track(name: string, props?: Props): void {
    this.safe(() => {
      if (!this.consent.analytics) return;
      if (props !== undefined && !validateProps(props)) {
        this.dropInvalid('custom', 'props');
        return;
      }
      this.emit({ type: 'custom', name, props: props === undefined ? undefined : { ...props } }, 'analytics');
    });
  }

  /**
   * Wireframe snapshot of developer-registered components on the current screen
   * (protocol §4b). Needs analytics + replay consent; never on sensitive screens.
   */
  layout(viewport: Viewport, nodes: LayoutNode[]): void {
    this.safe(() => {
      if (!(this.consent.analytics && this.consent.replay) || this.onSensitiveScreen() || !this.currentScreen) return;
      if (!Array.isArray(nodes) || typeof viewport !== 'object' || viewport === null) {
        this.dropInvalid('layout_keyframe', 'shape');
        return;
      }
      const r = (v: unknown, n: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : v);
      const vp = { w: r(viewport.w, 1), h: r(viewport.h, 1) } as Viewport;
      const ns = nodes.map((n) => ({ id: n?.id, kind: n?.kind, x: r(n?.x, 4), y: r(n?.y, 4), w: r(n?.w, 4), h: r(n?.h, 4) })) as LayoutNode[];
      const screen = this.currentScreen;
      const sig = JSON.stringify([vp, ns]);
      const sessionId = this.session?.id ?? null;
      if (sessionId !== null && sessionId === this.layoutSession && this.lastKeyframe.get(screen) === sig) return;
      const ok = this.emit({ type: 'layout_keyframe', screen_id: screen, viewport: vp, nodes: ns }, 'replay');
      if (ok) {
        if (this.layoutSession !== this.session?.id) {
          this.lastKeyframe.clear();
          this.layoutSession = this.session?.id ?? null;
        }
        this.lastKeyframe.set(screen, sig);
      }
    });
  }

  /** May the current screen's tree be captured now? (Cheap check before walking the UI.) */
  wantsTree(): boolean {
    return this.initialized && !this.disposed && this.consent.analytics && this.consent.replay && this.currentScreen !== null && !this.onSensitiveScreen();
  }

  /**
   * The whole current screen (protocol §4e). Returns its hash (null if refused); `sent` is
   * false when it equals the last tree of this screen in this session.
   */
  screenTree(viewport: Viewport, nodes: TreeNode[]): { hash: string; sent: boolean } | null {
    let result: { hash: string; sent: boolean } | null = null;
    this.safe(() => {
      if (!this.wantsTree() || !this.currentScreen) return;
      if (!validateViewport(viewport) || !validateTreeNodes(nodes)) {
        this.dropInvalid('screen_tree', 'shape');
        return;
      }
      const screen = this.currentScreen;
      const hash = treeHash(viewport, nodes);
      if (this.treeSession === this.session?.id && this.lastTree.get(screen) === hash) {
        result = { hash, sent: false };
        return;
      }
      if (!this.emit({ type: 'screen_tree', screen_id: screen, tree_hash: hash, viewport, nodes }, 'replay')) return;
      if (this.treeSession !== this.session?.id) {
        this.lastTree.clear();
        this.treeSession = this.session?.id ?? null;
      }
      this.lastTree.set(screen, hash);
      result = { hash, sent: true };
    });
    return result;
  }

  /** Offsets of one scroll container: `[ms since startedAt, y, x]`, 1–50 samples (protocol §4e). */
  scrollSample(screenId: string, node: string, startedAt: number, samples: [number, number, number][]): void {
    this.safe(() => {
      if (!(this.consent.analytics && this.consent.replay) || this.sensitive.has(screenId)) return;
      const rounded = samples.map(([dt, y, x]) => [Math.round(dt), Math.round(y * 10) / 10, Math.round(x * 10) / 10] as [number, number, number]);
      this.emit({ type: 'scroll_sample', screen_id: screenId, node, samples: rounded, ts: Math.round(startedAt) }, 'replay');
    });
  }

  /** Whether a request to `url` would be summarized (cheap check for bindings). */
  wantsRequest(url: string): boolean {
    if (!this.consent.diagnostics || this.networkHosts.length === 0) return false;
    const host = hostOf(url);
    return host !== null && hostAllowed(host, this.networkHosts);
  }

  /**
   * HTTP request summary (protocol §4d): only for allowlisted hosts; the URL is reduced to
   * host + route template here. `status` 0 = network error / no response.
   */
  request(method: string, url: string, status: number, durationMs: number): void {
    this.safe(() => {
      if (!this.wantsRequest(url)) return;
      const st = Number.isFinite(status) ? Math.floor(status / 100) : 0;
      this.emit(
        {
          type: 'request_summary',
          method: normalizeMethod(method),
          host: hostOf(url)!,
          route: templateRoute(url),
          status_class: st >= 1 && st <= 5 ? st : 0,
          duration_ms: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : durationMs,
        },
        'diagnostics',
      );
    });
  }

  /** Time to first screen (once per process, or `warm` after a session-timeout resume). */
  startup(durationMs: number, kind: 'cold' | 'warm'): void {
    this.safe(() => {
      this.emit(
        { type: 'startup_summary', duration_ms: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : durationMs, start_kind: kind },
        'diagnostics',
      );
    });
  }

  /** Frame statistics for the current screen visit (needs analytics + diagnostics). */
  frames(frames: number, slowFrames: number, frozenFrames: number, durationMs: number): void {
    this.safe(() => {
      this.emit(
        {
          type: 'frame_summary',
          frames,
          slow_frames: slowFrames,
          frozen_frames: frozenFrames,
          duration_ms: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : durationMs,
        },
        'diagnostics',
      );
    });
  }

  /** Diagnostics: only the error kind (e.g. `TypeError`) — never messages or stacks. */
  captureError(errorType: string, handled: boolean): void {
    this.safe(() => {
      if (!this.consent.diagnostics) return;
      this.emit({ type: 'error_summary', error_type: errorType, handled }, 'diagnostics');
    });
  }

  onBackground(): void {
    this.safe(() => {
      if (this.backgroundAt !== null) return;
      const t = this.now();
      this.backgroundAt = t;
      if (this.consent.analytics) {
        this.emit({ type: 'app_background', foreground_ms: Math.max(0, t - this.fgAnchor) }, 'analytics');
      }
      if (this.cfg.sendOnBackground) this.kick(true);
      this.persistQueue(true);
    });
  }

  onForeground(): void {
    this.safe(() => {
      if (this.backgroundAt === null) return;
      const t = this.now();
      const away = t - this.backgroundAt;
      this.backgroundAt = null;
      this.fgAnchor = t;
      const expired = away >= this.cfg.sessionTimeoutMs;
      if (this.consent.analytics) {
        if (expired) this.startSession(true);
        else this.emit({ type: 'app_foreground' }, 'analytics');
      } else if (expired) {
        this.session = null;
      }
      // Back from a failed upload (e.g. offline spell): retry now instead of waiting out backoff.
      // Also sends what was only saved when the app was closed.
      if (this.backoffAttempt > 0 || !this.cfg.sendOnBackground) this.kick(true);
    });
  }

  /** New anonymous identity and session (e.g. on logout). Queued events keep their old identity. */
  reset(): void {
    this.safe(() => {
      const any = this.consent.analytics || this.consent.diagnostics;
      this.anonId = any ? this.uuid() : null;
      this.persist(KEY_ANON, this.anonId ?? '');
      this.session = null;
      this.lastEmittedScreen = null;
      if (this.consent.analytics) this.startSession(false);
      this.persistQueue(true);
    });
  }

  /** Sends everything queued. Explicit flushes skip backoff (but honour 429 Retry-After). */
  async flush(): Promise<void> {
    if (this.disposed) return;
    try {
      while (this.inflight) await this.inflight;
      this.inflight = this.drain(true).finally(() => {
        this.inflight = null;
      });
      await this.inflight;
    } catch (err) {
      this.log('flush failed', err);
    }
  }

  /** Resolves when no delivery is in flight. */
  /** Resolves when no delivery and no storage write is in flight. */
  async idle(): Promise<void> {
    while (this.inflight || this.writesInFlight > 0) {
      if (this.inflight) await this.inflight;
      await this.writeChain;
    }
  }

  queueSize(): number {
    return this.queue.length;
  }

  // ───────────────────────── consent & sessions ─────────────────────────

  private applyConsent(next: Consent, persist: boolean): void {
    const prev = this.consent;
    this.consent = next;
    if (persist) this.persist(KEY_CONSENT, JSON.stringify(next));

    const anyNow = next.analytics || next.diagnostics;
    if (anyNow && !this.anonId) {
      this.anonId = this.uuid();
      this.persist(KEY_ANON, this.anonId);
    }

    if (prev.analytics && !next.analytics) {
      this.purge(['analytics', 'replay']);
      this.session = null;
      this.lastEmittedScreen = null;
    }
    if (prev.diagnostics && !next.diagnostics) this.purge(['diagnostics']);
    if (!anyNow) this.session = null;

    const prevReplay = prev.analytics && prev.replay;
    const nowReplay = next.analytics && next.replay;
    if (prevReplay && !nowReplay) {
      this.purge(['replay']);
      for (const { event } of this.queue) {
        stripPosition(event);
      }
    }

    if (!prev.analytics && next.analytics) this.startSession(false);

    if (anyNow) this.ensureIntervalTimer();
    else {
      this.clearTimer('intervalTimer');
      this.clearTimer('retryTimer');
    }
    this.persistQueue(true);
  }

  private startSession(fromForeground: boolean): void {
    this.session = { id: this.uuid(), seq: 0 };
    this.lastEmittedScreen = null;
    this.fgAnchor = this.now();
    this.emit({ type: 'session_start' }, 'analytics', true);
    if (fromForeground) this.emit({ type: 'app_foreground' }, 'analytics');
    if (this.currentScreen) this.emitScreenView();
  }

  private emitScreenView(): void {
    const screenId = this.currentScreen;
    if (!screenId) return;
    const ok = this.emit(
      {
        type: 'screen_view',
        screen_id: screenId,
        prev_screen_id: this.lastEmittedScreen ?? undefined,
        layout_id: this.currentLayout,
        sensitive: this.sensitive.has(screenId) ? true : undefined,
      },
      'analytics',
    );
    if (ok) this.lastEmittedScreen = screenId;
  }

  private onSensitiveScreen(): boolean {
    return this.currentScreen !== null && this.sensitive.has(this.currentScreen);
  }

  private purge(purposes: Purpose[]): void {
    this.queue = this.queue.filter((e) => !purposes.includes(e.event.purpose));
  }

  // ───────────────────────── capture ─────────────────────────

  private emit(input: EventInput, purpose: Purpose, noScreen = false): boolean {
    if (this.disposed || !this.initialized) return false;
    const allowed =
      purpose === 'diagnostics'
        ? this.consent.diagnostics
        : purpose === 'replay'
          ? this.consent.analytics && this.consent.replay
          : this.consent.analytics;
    if (!allowed) return false;
    if (!this.anonId) return false;
    if (!this.session) this.session = { id: this.uuid(), seq: 0 };

    const event: AnalyticsEvent = {
      id: this.uuid(),
      type: input.type,
      session_id: this.session.id,
      seq: this.session.seq + 1,
      ts: Math.round(this.now()),
      purpose,
    };
    // Diagnostics events carry the screen only when analytics (navigation) consent exists too.
    const screenAllowed = purpose !== 'diagnostics' || this.consent.analytics;
    if (!noScreen && screenAllowed && input.screen_id === undefined && this.currentScreen) {
      event.screen_id = this.currentScreen;
    }
    for (const [k, v] of Object.entries(input)) {
      if (v !== undefined && k !== 'type') (event as unknown as Record<string, unknown>)[k] = v;
    }

    const reason = validateEvent(event);
    if (reason) {
      this.dropInvalid(input.type, reason);
      return false;
    }
    // Coordinates are validated above, then kept only with replay consent.
    if (event.type === 'tap' && !(this.consent.analytics && this.consent.replay)) {
      stripPosition(event);
    }

    this.session.seq = event.seq;
    this.queue.push({ event, anonId: this.anonId });
    while (this.queue.length > this.cfg.maxQueueSize) {
      this.queue.shift();
      this.stats.droppedOverflow++;
    }
    if (this.queue.length >= this.cfg.flushAt) this.kick(false);
    this.persistQueue(false);
    return true;
  }

  // ───────────────────────── delivery ─────────────────────────

  /** Starts a background drain if none is running. */
  /**
   * `lifecycle` = app opened or sent to background: send now, skipping retry backoff (a 429
   * Retry-After is still honoured). Otherwise events queued after an offline spell would wait
   * out the backoff — minutes — and could be lost if the app is then uninstalled.
   */
  private kick(lifecycle: boolean): void {
    if (this.disposed || this.queue.length === 0) return;
    if (!lifecycle && this.backgroundAt !== null && !this.cfg.sendOnBackground) return;
    if (this.inflight) {
      // Don't swallow a lifecycle send behind a drain that may stop for backoff: re-run after it.
      if (lifecycle) this.rerunLifecycle = true;
      return;
    }
    this.inflight = this.drain(lifecycle).finally(() => {
      this.inflight = null;
      if (this.rerunLifecycle) {
        this.rerunLifecycle = false;
        this.kick(true);
      }
    });
  }

  private async drain(explicit: boolean): Promise<void> {
    // Events captured while this is uploading wait for the next round instead of following one by one.
    const last = this.queue[this.queue.length - 1];
    while (!this.paused && !this.disposed) {
      const t = this.now();
      if (t < this.notBefore) {
        this.scheduleRetry(this.notBefore - t);
        return;
      }
      if (!explicit && t < this.backoffUntil) return;

      const next = this.nextBatch();
      if (!next) return;
      const { batch, ids } = next;

      let res: TransportResult;
      try {
        res = await this.deps.transport(batch);
      } catch (err) {
        this.log('transport error', err);
        res = { status: 0 };
      }
      const s = res.status;

      if (s >= 200 && s < 300) {
        this.remove(ids);
        this.pending = null;
        this.backoffAttempt = 0;
        this.backoffUntil = 0;
        this.batchLimit = this.cfg.maxBatchSize;
        this.stats.sentBatches++;
        if (this.queue.length < this.cfg.flushAt && !this.queue.includes(last!)) return;
        continue;
      }
      if (s === 401) {
        this.remove(ids);
        this.pending = null;
        this.stats.droppedRejected += ids.size;
        this.paused = true;
        this.log('project key rejected (401); sending paused');
        return;
      }
      if (s === 413) {
        this.pending = null;
        if (ids.size <= 1) {
          this.remove(ids);
          this.stats.droppedRejected += ids.size;
        } else {
          this.batchLimit = Math.max(1, Math.floor(ids.size / 2));
        }
        continue;
      }
      if (s === 429) {
        this.notBefore = this.now() + (res.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS);
        this.scheduleRetry(this.notBefore - this.now());
        return;
      }
      if (s >= 400 && s < 500 && s !== 408) {
        this.remove(ids);
        this.pending = null;
        this.stats.droppedRejected += ids.size;
        this.log(`batch rejected (${s}); dropped`);
        continue;
      }
      // Network error, 408 or 5xx → keep the batch (same batch_id) and back off.
      this.backoffAttempt++;
      const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (this.backoffAttempt - 1));
      const delay = Math.round(base * (0.5 + this.random() * 0.5));
      this.backoffUntil = this.now() + delay;
      this.scheduleRetry(delay);
      return;
    }
  }

  private nextBatch(): { batch: Batch; ids: Set<string> } | null {
    if (this.queue.length === 0) {
      this.pending = null;
      return null;
    }
    let entries: QueueEntry[] = [];
    if (this.pending) {
      const p = this.pending;
      entries = this.queue.filter((e) => p.ids.has(e.event.id));
      if (entries.length === 0) this.pending = null;
    }
    if (!this.pending) {
      const anonId = this.queue[0]!.anonId;
      for (const e of this.queue) {
        if (e.anonId !== anonId || entries.length >= this.batchLimit) break;
        entries.push(e);
      }
      this.pending = { batchId: this.uuid(), anonId, ids: new Set(entries.map((e) => e.event.id)) };
    }
    const p = this.pending!;
    const d = this.deps.device;
    const batch: Batch = {
      protocol_version: 1,
      project_key: this.cfg.projectKey,
      batch_id: p.batchId,
      sent_at: Math.round(this.now()),
      sdk: { name: this.deps.sdk.name, version: this.deps.sdk.version },
      app: this.cfg.appBuild ? { version: this.cfg.appVersion, build: this.cfg.appBuild } : { version: this.cfg.appVersion },
      device: {
        platform: d.platform,
        ui_toolkit: d.uiToolkit,
        ...(d.osVersion ? { os_version: d.osVersion } : {}),
        ...(d.formFactor ? { form_factor: d.formFactor } : {}),
      },
      anon_id: p.anonId,
      events: entries.map((e) => ({ ...e.event, ...(e.event.props ? { props: { ...e.event.props } } : {}) })),
    };
    return { batch, ids: new Set(p.ids) };
  }

  private remove(ids: Set<string>): void {
    this.queue = this.queue.filter((e) => !ids.has(e.event.id));
    // Immediate: a kill right after an acknowledged send must not resend it.
    this.persistQueue(true);
  }

  // ───────────────────────── persistence ─────────────────────────

  /** Saves the unsent queue. `immediate` for lifecycle/consent changes, otherwise debounced. */
  private persistQueue(immediate: boolean): void {
    if (this.disposed || !this.initialized) return;
    if (!immediate) {
      if (this.persistTimer === null) {
        this.persistTimer = this.timers.setTimeout(() => {
          this.persistTimer = null;
          this.persistQueue(true);
        }, PERSIST_DEBOUNCE_MS);
      }
      return;
    }
    this.clearTimer('persistTimer');
    const snapshot: StoredQueue = {
      v: QUEUE_FORMAT,
      entries: this.queue.map((q) => ({ e: q.event, a: q.anonId })),
      pending: this.pending ? { b: this.pending.batchId, a: this.pending.anonId, ids: [...this.pending.ids] } : null,
    };
    let json: string;
    try {
      json = JSON.stringify(snapshot);
    } catch (err) {
      this.log('queue serialize failed', err);
      return;
    }
    this.writesInFlight++;
    this.writeChain = this.writeChain
      .then(() => this.deps.storage.setItem(KEY_QUEUE, json))
      .catch((err) => this.log('queue persist failed', err))
      .finally(() => {
        this.writesInFlight--;
      });
  }

  // ───────────────────────── timers & utils ─────────────────────────

  private scheduleRetry(ms: number): void {
    this.clearTimer('retryTimer');
    if (this.disposed) return;
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      this.kick(false);
    }, Math.max(0, ms));
  }

  private ensureIntervalTimer(): void {
    if (this.intervalTimer !== null || this.cfg.flushIntervalMs <= 0 || this.disposed) return;
    const tick = () => {
      this.intervalTimer = null;
      if (this.disposed || !(this.consent.analytics || this.consent.diagnostics)) return;
      this.kick(false);
      this.intervalTimer = this.timers.setTimeout(tick, this.cfg.flushIntervalMs);
    };
    this.intervalTimer = this.timers.setTimeout(tick, this.cfg.flushIntervalMs);
  }

  private clearTimer(which: 'retryTimer' | 'intervalTimer' | 'persistTimer'): void {
    if (this[which] !== null) {
      this.timers.clearTimeout(this[which]);
      this[which] = null;
    }
  }

  private persist(key: string, value: string): void {
    this.deps.storage.setItem(key, value).catch((err) => this.log('storage write failed', err));
  }

  private dropInvalid(what: string, reason: string): void {
    this.stats.droppedInvalid++;
    this.log(`dropped invalid ${what}: ${reason}`);
  }

  private safe(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log('internal error', err);
    }
  }

  private log(msg: string, err?: unknown): void {
    if (this.cfg.debug) console.warn(`[pixelfree] ${msg}`, err ?? '');
  }
}
