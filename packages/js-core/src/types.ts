/** Types mirroring protocol/schema/batch.v1.schema.json. */

export type Purpose = 'analytics' | 'diagnostics' | 'replay';

export interface Consent {
  analytics: boolean;
  diagnostics: boolean;
  replay: boolean;
}

export const NO_CONSENT: Readonly<Consent> = Object.freeze({
  analytics: false,
  diagnostics: false,
  replay: false,
});

export type EventType =
  | 'session_start'
  | 'app_foreground'
  | 'app_background'
  | 'screen_view'
  | 'tap'
  | 'scroll_summary'
  | 'custom'
  | 'error_summary'
  | 'layout_keyframe'
  | 'screen_tree'
  | 'scroll_sample'
  | 'request_summary'
  | 'startup_summary'
  | 'frame_summary';

export type LayoutKind = 'button' | 'text' | 'image' | 'input' | 'list' | 'card' | 'container' | 'other';

/** One developer-registered component, normalized by the viewport (protocol §4b). */
export interface LayoutNode {
  id: string;
  kind: LayoutKind;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type TreeKind = 'view' | 'text' | 'image' | 'icon' | 'input' | 'button' | 'switch' | 'scroll' | 'list' | 'other';

/** One node of a {@link AnalyticsEvent} `screen_tree` (protocol §4e). Never contains text. */
export interface TreeNode {
  id: string;
  p: number;
  k: TreeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  bg?: string;
  fg?: string;
  bc?: string;
  r?: number;
  bw?: number;
  fs?: number;
  fw?: number;
  ta?: 'l' | 'c' | 'r';
  ln?: number;
  lw?: number;
  o?: number;
  cw?: number;
  ch?: number;
  sx?: number;
  sy?: number;
  m?: boolean;
}

/** Where a tap landed on the current screen tree. */
export interface TreeHit {
  node: string;
  nx: number;
  ny: number;
  tree_hash: string;
}

export interface Viewport {
  w: number;
  h: number;
}

export type PropValue = string | number | boolean | null;
export type Props = Record<string, PropValue>;

export interface AnalyticsEvent {
  id: string;
  type: EventType;
  session_id: string;
  seq: number;
  ts: number;
  purpose: Purpose;
  screen_id?: string;
  prev_screen_id?: string;
  layout_id?: string;
  sensitive?: boolean;
  target_id?: string;
  x?: number;
  y?: number;
  max_offset_y?: number;
  duration_ms?: number;
  foreground_ms?: number;
  name?: string;
  props?: Props;
  error_type?: string;
  handled?: boolean;
  viewport?: Viewport;
  nodes?: LayoutNode[] | TreeNode[];
  tree_hash?: string;
  node?: string;
  nx?: number;
  ny?: number;
  samples?: [number, number, number][];
  method?: string;
  host?: string;
  route?: string;
  status_class?: number;
  start_kind?: 'cold' | 'warm';
  frames?: number;
  slow_frames?: number;
  frozen_frames?: number;
}

export type Platform = 'android' | 'ios' | 'web' | 'other';
export type UiToolkit =
  | 'react_native'
  | 'flutter'
  | 'android_views'
  | 'jetpack_compose'
  | 'uikit'
  | 'swiftui'
  | 'web'
  | 'other';
export type FormFactor = 'phone' | 'tablet' | 'desktop' | 'tv' | 'other';

export interface DeviceInfo {
  platform: Platform;
  osVersion?: string;
  uiToolkit: UiToolkit;
  formFactor?: FormFactor;
}

export interface Batch {
  protocol_version: 1;
  project_key: string;
  batch_id: string;
  sent_at: number;
  sdk: { name: string; version: string };
  app: { version: string; build?: string };
  device: {
    platform: Platform;
    os_version?: string;
    ui_toolkit: UiToolkit;
    form_factor?: FormFactor;
  };
  anon_id: string;
  events: AnalyticsEvent[];
}

export interface TransportResult {
  /** HTTP status; use 0 for network errors. */
  status: number;
  /** Parsed Retry-After, in ms. */
  retryAfterMs?: number;
}

export type Transport = (batch: Batch) => Promise<TransportResult>;

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AnalyticsConfig {
  /** Public project key (`pk_…`). Not a secret. */
  projectKey: string;
  /** Ingestion base URL, e.g. `https://analytics.example.com`. */
  endpoint: string;
  appVersion: string;
  appBuild?: string;
  /** Send early when this many events are queued. Default 200. */
  flushAt?: number;
  /** Everything captured in this time goes out as one upload. 0 disables the timer. Default 60000. */
  flushIntervalMs?: number;
  /**
   * Send what is queued when the app is closed or sent to the background. Default true.
   * With false it is only saved on the device and sent the next time the app is opened: one
   * upload less per visit, but the last minute of users who never come back is never received.
   */
  sendOnBackground?: boolean;
  /** Max queued events; oldest are dropped on overflow. Default 1000. */
  maxQueueSize?: number;
  /** Max events per request (protocol cap 500). Default 500. */
  maxBatchSize?: number;
  /** Background time after which a new session starts. Default 30 min. */
  sessionTimeoutMs?: number;
  /**
   * Hosts whose requests may be summarized (protocol §4d): exact names or `*.example.com`.
   * Empty (default) = no network capture.
   */
  networkHosts?: string[];
  /** Screens where taps/scrolls are never captured. */
  sensitiveScreens?: string[];
  /** Log dropped events and transport errors to console. */
  debug?: boolean;
}

export interface SdkInfo {
  name: string;
  version: string;
}

export interface CoreDeps {
  transport: Transport;
  storage: KeyValueStorage;
  device: DeviceInfo;
  sdk: SdkInfo;
  now?: () => number;
  uuid?: () => string;
  timers?: Timers;
  random?: () => number;
}

export interface SdkStats {
  droppedInvalid: number;
  droppedOverflow: number;
  droppedRejected: number;
  sentBatches: number;
}
