import AsyncStorage from '@react-native-async-storage/async-storage';
import { gzipSync } from 'fflate';
import {
  AnalyticsCore,
  createFetchTransport,
  type AnalyticsConfig,
  type Consent,
  type DeviceInfo,
  type KeyValueStorage,
  type LayoutKind,
  type LayoutNode,
  type Props,
  type Transport,
} from '@pixelfree/core';
import { AppState, Dimensions, Platform, type GestureResponderEvent } from 'react-native';
import { toScreenId } from './screenId';

export const SDK_NAME = 'pixelfree-react-native';
export const SDK_VERSION = '0.1.0';

export interface ReactNativeAnalyticsConfig extends AnalyticsConfig {
  /** Report uncaught JS errors (type name only) when diagnostics consent is granted. Default true. */
  captureErrors?: boolean;
  /** Gzip request bodies ≥ 1 KB. Default true. */
  gzip?: boolean;
  /** Overrides for tests or custom platforms. */
  transport?: Transport;
  storage?: KeyValueStorage;
}

function detectDevice(): DeviceInfo {
  const os = Platform.OS;
  const platform: DeviceInfo['platform'] = os === 'android' || os === 'ios' || os === 'web' ? os : 'other';
  let osVersion: string | undefined;
  if (os === 'android') {
    const release = (Platform.constants as { Release?: string } | undefined)?.Release;
    osVersion = release ? String(release).split('.')[0] : undefined;
  } else if (os === 'ios') {
    osVersion = String(Platform.Version).split('.')[0];
  }
  const { width, height } = Dimensions.get('window');
  const isPad = (Platform as { isPad?: boolean }).isPad === true;
  const formFactor: DeviceInfo['formFactor'] = Platform.isTV
    ? 'tv'
    : isPad || Math.min(width, height) >= 600
      ? 'tablet'
      : 'phone';
  return { platform, osVersion: osVersion || undefined, uiToolkit: 'react_native', formFactor };
}

const asyncStorageAdapter: KeyValueStorage = {
  getItem: (k) => AsyncStorage.getItem(k),
  setItem: (k, v) => AsyncStorage.setItem(k, v),
};

type ErrorHandler = (error: unknown, isFatal?: boolean) => void;
interface ErrorUtilsLike {
  getGlobalHandler(): ErrorHandler;
  setGlobalHandler(h: ErrorHandler): void;
}

/**
 * React Native binding around {@link AnalyticsCore}. Create one per app
 * (normally via `<AnalyticsProvider>`), call {@link setConsent} after your
 * privacy flow — nothing is captured before that.
 */
export class Pixelfree {
  readonly core: AnalyticsCore;
  readonly ready: Promise<void>;
  private appStateSub: { remove(): void } | null = null;
  private prevErrorHandler: ErrorHandler | null = null;
  private lastScreen: string | null = null;
  /** screenId → nodeId → registered component (LayoutScope / TrackedView / TrackedPressable). */
  private layoutRegistry = new Map<string, Map<string, { kind: LayoutKind; ref: { current: unknown } }>>();
  private captureTimer: ReturnType<typeof setTimeout> | null = null;
  private capturing = false;

  constructor(config: ReactNativeAnalyticsConfig) {
    this.core = new AnalyticsCore(config, {
      transport:
        config.transport ??
        createFetchTransport({
          endpoint: config.endpoint,
          projectKey: config.projectKey,
          // Hermes has no CompressionStream; fflate is pure JS (~8 KB).
          compress: config.gzip === false ? undefined : (d) => gzipSync(d, { level: 6 }),
        }),
      storage: config.storage ?? asyncStorageAdapter,
      device: detectDevice(),
      sdk: { name: SDK_NAME, version: SDK_VERSION },
    });
    this.ready = this.core.init();
    this.attachLifecycle();
    if (config.captureErrors !== false) this.attachErrorHandler();
  }

  setConsent(consent: Consent): void {
    this.core.setConsent(consent);
  }

  getConsent(): Consent {
    return this.core.getConsent();
  }

  /** Records a screen view. Consecutive duplicates (e.g. param-only navigation changes) are ignored. */
  screen(name: string, opts?: { layoutId?: string }): void {
    const id = toScreenId(name);
    if (!id || id === this.lastScreen) return;
    this.lastScreen = id;
    this.core.screen(id, opts);
    this.requestLayoutCapture();
  }

  // ───────────── wireframe replay (protocol §4b) ─────────────

  /** Registers a component for layout capture under `screenId`. Returns an unregister function. */
  registerLayoutNode(screenId: string, nodeId: string, kind: LayoutKind, ref: { current: unknown }): () => void {
    let nodes = this.layoutRegistry.get(screenId);
    if (!nodes) {
      nodes = new Map();
      this.layoutRegistry.set(screenId, nodes);
    }
    const entry = { kind, ref };
    nodes.set(nodeId, entry);
    this.requestLayoutCapture();
    return () => {
      const current = this.layoutRegistry.get(screenId);
      if (current?.get(nodeId) === entry) current.delete(nodeId);
      if (current && current.size === 0) this.layoutRegistry.delete(screenId);
    };
  }

  /** Debounced (300 ms) keyframe capture of the current screen. Cheap no-op without replay consent. */
  requestLayoutCapture(delayMs = 300): void {
    const c = this.core.getConsent();
    if (!(c.analytics && c.replay)) return;
    if (this.captureTimer) clearTimeout(this.captureTimer);
    this.captureTimer = setTimeout(() => {
      this.captureTimer = null;
      void this.captureLayout();
    }, delayMs);
  }

  private async captureLayout(): Promise<void> {
    if (this.capturing) {
      this.requestLayoutCapture();
      return;
    }
    const screen = this.core.getCurrentScreen();
    const registered = screen ? this.layoutRegistry.get(screen) : undefined;
    const c = this.core.getConsent();
    if (!registered || registered.size === 0 || !(c.analytics && c.replay)) return;
    this.capturing = true;
    try {
      const { width, height } = Dimensions.get('window');
      if (!(width > 0 && height > 0)) return;
      const entries = [...registered.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const measured = await Promise.all(entries.map(([id, { kind, ref }]) => measure(ref.current).then((r) => ({ id, kind, r }))));
      // The user may have navigated while measuring; only commit for the same screen.
      if (this.core.getCurrentScreen() !== screen) return;
      const nodes: LayoutNode[] = [];
      for (const { id, kind, r } of measured) {
        if (!r || r.w <= 0 || r.h <= 0) continue;
        nodes.push({ id, kind, x: r.x / width, y: r.y / height, w: r.w / width, h: r.h / height });
      }
      if (nodes.length > 0) this.core.layout({ w: width, h: height }, nodes.slice(0, 200));
    } catch {
      // never interfere with the host app
    } finally {
      this.capturing = false;
    }
  }

  tap(targetId: string, coords?: { x: number; y: number }): void {
    this.core.tap(targetId, coords);
  }

  /** Tap from a press event; coordinates are normalized to the window (sent only with replay consent). */
  tapFromEvent(targetId: string, e?: GestureResponderEvent): void {
    const ne = e?.nativeEvent;
    if (!ne || typeof ne.pageX !== 'number') {
      this.core.tap(targetId);
      return;
    }
    const { width, height } = Dimensions.get('window');
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    this.core.tap(targetId, {
      x: width > 0 ? clamp(ne.pageX / width) : 0,
      y: height > 0 ? clamp(ne.pageY / height) : 0,
    });
  }

  scroll(targetId: string, maxOffsetY: number, durationMs: number): void {
    this.core.scroll(targetId, maxOffsetY, durationMs);
  }

  track(name: string, props?: Props): void {
    this.core.track(name, props);
  }

  captureError(error: unknown, handled = true): void {
    this.core.captureError(errorTypeOf(error), handled);
  }

  flush(): Promise<void> {
    return this.core.flush();
  }

  /** New anonymous identity + session (call on logout). */
  reset(): void {
    this.lastScreen = null;
    this.core.reset();
  }

  /** Removes listeners and stops timers. */
  destroy(): void {
    this.appStateSub?.remove();
    this.appStateSub = null;
    const eu = getErrorUtils();
    if (eu && this.prevErrorHandler) eu.setGlobalHandler(this.prevErrorHandler);
    this.prevErrorHandler = null;
    this.core.dispose();
  }

  private attachLifecycle(): void {
    // currentState may be null/undefined before the first event on newer RN versions.
    let last: string | null | undefined = AppState.currentState;
    this.appStateSub = AppState.addEventListener('change', (next) => {
      // iOS passes through "inactive" (control centre, app switcher); only real transitions count.
      if (next === 'background' && last !== 'background') this.core.onBackground();
      if (next === 'active' && last === 'background') this.core.onForeground();
      if (next !== 'inactive') last = next;
    });
  }

  private attachErrorHandler(): void {
    const eu = getErrorUtils();
    if (!eu) return;
    const prev = eu.getGlobalHandler();
    this.prevErrorHandler = prev;
    eu.setGlobalHandler((error, isFatal) => {
      try {
        this.core.captureError(errorTypeOf(error), false);
        if (isFatal) void this.core.flush();
      } catch {
        // never interfere with the host app's crash handling
      }
      prev?.(error, isFatal);
    });
  }
}

interface Measurable {
  measure(cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void): void;
}

/**
 * Page coordinates (same space as touch `pageX/pageY`, so tap dots line up with boxes).
 * `measureInWindow` is avoided: on Android it is offset by the status bar.
 * Resolves null for unmounted or non-host components (500 ms timeout).
 */
function measure(node: unknown): Promise<{ x: number; y: number; w: number; h: number } | null> {
  const m = node as Partial<Measurable> | null;
  if (!m || typeof m.measure !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 500);
    try {
      m.measure!((_x, _y, w, h, pageX, pageY) => {
        clearTimeout(t);
        const ok = [pageX, pageY, w, h].every((v) => typeof v === 'number' && Number.isFinite(v));
        resolve(ok ? { x: pageX, y: pageY, w, h } : null);
      });
    } catch {
      clearTimeout(t);
      resolve(null);
    }
  });
}

function getErrorUtils(): ErrorUtilsLike | undefined {
  const eu = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  return eu && typeof eu.setGlobalHandler === 'function' ? eu : undefined;
}

/** Error kind only — messages and stacks can contain user data and are never sent in v1. */
export function errorTypeOf(error: unknown): string {
  if (error instanceof Error) return (error.name || error.constructor?.name || 'Error').slice(0, 128);
  return typeof error === 'object' && error !== null ? 'NonErrorObject' : `NonError_${typeof error}`;
}
