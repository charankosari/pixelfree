/**
 * Local validation mirroring protocol/schema/batch.v1.schema.json.
 * Invalid events are dropped entirely, never truncated (protocol §5b).
 */
import type { AnalyticsEvent, Props } from './types';

export const IDENT_RE = /^[A-Za-z0-9_.:/-]{1,128}$/;
export const EVENT_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
export const PROP_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const MAX_PROPS = 20;
export const MAX_PROP_STRING = 128;
const MIN_TS = 1500000000000;
const MAX_TS = 4102444800000;

export const isIdent = (v: unknown): v is string => typeof v === 'string' && IDENT_RE.test(v);
export const isEventName = (v: unknown): v is string => typeof v === 'string' && EVENT_NAME_RE.test(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isUnit = (v: unknown): v is number => isFiniteNumber(v) && v >= 0 && v <= 1;
const isNonNegInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

export function validateProps(props: unknown): props is Props {
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return false;
  const proto = Object.getPrototypeOf(props);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Object.keys(props);
  if (keys.length > MAX_PROPS) return false;
  for (const k of keys) {
    if (!PROP_KEY_RE.test(k)) return false;
    const v = (props as Record<string, unknown>)[k];
    if (v === null || typeof v === 'boolean') continue;
    if (typeof v === 'string') {
      if (v.length > MAX_PROP_STRING) return false;
      continue;
    }
    if (isFiniteNumber(v)) continue;
    return false;
  }
  return true;
}

/** Returns null when valid, otherwise a short reason. */
export function validateEvent(e: AnalyticsEvent): string | null {
  if (!UUID_RE.test(e.id)) return 'id';
  if (!UUID_RE.test(e.session_id)) return 'session_id';
  if (!Number.isInteger(e.seq) || e.seq < 1) return 'seq';
  if (!Number.isInteger(e.ts) || e.ts < MIN_TS || e.ts > MAX_TS) return 'ts';
  for (const f of ['screen_id', 'prev_screen_id', 'layout_id', 'target_id'] as const) {
    if (e[f] !== undefined && !isIdent(e[f])) return f;
  }
  if ((e.x === undefined) !== (e.y === undefined)) return 'x_y_pair';
  if (e.x !== undefined && (!isUnit(e.x) || !isUnit(e.y))) return 'x_y_range';
  if (e.max_offset_y !== undefined && !(isFiniteNumber(e.max_offset_y) && e.max_offset_y >= 0)) return 'max_offset_y';
  if (e.duration_ms !== undefined && !isNonNegInt(e.duration_ms)) return 'duration_ms';
  if (e.foreground_ms !== undefined && !isNonNegInt(e.foreground_ms)) return 'foreground_ms';
  if (e.name !== undefined && !isEventName(e.name)) return 'name';
  if (e.props !== undefined && !validateProps(e.props)) return 'props';
  if (e.sensitive !== undefined && typeof e.sensitive !== 'boolean') return 'sensitive';

  switch (e.type) {
    case 'screen_view':
      if (e.screen_id === undefined) return 'screen_id_required';
      break;
    case 'tap':
    case 'scroll_summary':
      if (e.target_id === undefined) return 'target_id_required';
      break;
    case 'custom':
      if (e.name === undefined) return 'name_required';
      break;
    case 'error_summary':
      if (typeof e.error_type !== 'string' || e.error_type.length < 1 || e.error_type.length > 128) return 'error_type';
      if (typeof e.handled !== 'boolean') return 'handled';
      if (e.purpose !== 'diagnostics') return 'purpose';
      break;
    case 'app_background':
      if (e.foreground_ms === undefined) return 'foreground_ms_required';
      break;
    case 'session_start':
    case 'app_foreground':
      break;
    default:
      return 'type';
  }
  return null;
}
