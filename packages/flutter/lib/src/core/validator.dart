// Local mirror of protocol/schema/batch.v1.schema.json (`$defs/event`).
//
// An event that fails validation is dropped entirely (protocol §5b) — never
// truncated or partially sent.

final RegExp _uuidRe = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');
final RegExp _identRe = RegExp(r'^[A-Za-z0-9_.:/-]{1,128}$');
final RegExp _nameRe = RegExp(r'^[a-z][a-z0-9_]{0,63}$');
final RegExp _propKeyRe = RegExp(r'^[a-z][a-z0-9_]{0,39}$');

const int kMinEpochMs = 1500000000000;
const int kMaxEpochMs = 4102444800000;
const int kMaxProps = 20;
const int kMaxPropStringLength = 128;
const int kMaxErrorTypeLength = 128;

const Set<String> kEventTypes = <String>{
  'session_start',
  'app_foreground',
  'app_background',
  'screen_view',
  'tap',
  'scroll_summary',
  'custom',
  'error_summary',
};

const Set<String> kPurposes = <String>{'analytics', 'diagnostics', 'replay'};

const Set<String> _allowedKeys = <String>{
  'id',
  'type',
  'session_id',
  'seq',
  'ts',
  'purpose',
  'screen_id',
  'prev_screen_id',
  'layout_id',
  'sensitive',
  'target_id',
  'x',
  'y',
  'max_offset_y',
  'duration_ms',
  'foreground_ms',
  'name',
  'props',
  'error_type',
  'handled',
};

bool isUuid(Object? v) => v is String && _uuidRe.hasMatch(v);

/// `screen_id`, `target_id`, `layout_id` format.
bool isIdentifier(Object? v) => v is String && _identRe.hasMatch(v);

/// Custom event name format.
bool isEventName(Object? v) => v is String && _nameRe.hasMatch(v);

bool _isFiniteNum(Object? v) => v is num && v.isFinite;

/// JSON-Schema `maxLength` counts code points, not UTF-16 units.
int _codePointLength(String s) => s.runes.length;

bool _isUnit(Object? v) => _isFiniteNum(v) && (v as num) >= 0 && v <= 1;

bool _isNonNegInt(Object? v) => v is int && v >= 0;

/// Validates a custom-event `props` object. Returns an error string or null.
String? validateProps(Object? props) {
  if (props is! Map) return 'props must be an object';
  if (props.length > kMaxProps) return 'props has more than $kMaxProps keys';
  for (final entry in props.entries) {
    final key = entry.key;
    if (key is! String || !_propKeyRe.hasMatch(key)) {
      return 'invalid prop key "$key"';
    }
    final v = entry.value;
    if (v == null || v is bool) continue;
    if (v is num) {
      if (!v.isFinite) return 'prop "$key" is not a finite number';
      continue;
    }
    if (v is String) {
      if (_codePointLength(v) > kMaxPropStringLength) {
        return 'prop "$key" string longer than $kMaxPropStringLength';
      }
      continue;
    }
    return 'prop "$key" has unsupported type ${v.runtimeType}';
  }
  return null;
}

/// Validates a fully-built event map against the v1 event schema.
/// Returns `null` when valid, otherwise a short reason (for debug logs).
String? validateEvent(Map<String, Object?> e) {
  for (final key in e.keys) {
    if (!_allowedKeys.contains(key)) return 'unknown field "$key"';
  }
  // Absent-vs-null: the schema has no nullable fields, so a present null is
  // invalid. The core strips nulls before validation.
  for (final entry in e.entries) {
    if (entry.value == null) return 'field "${entry.key}" is null';
  }

  final type = e['type'];
  if (!isUuid(e['id'])) return 'invalid id';
  if (type is! String || !kEventTypes.contains(type)) return 'invalid type';
  if (!isUuid(e['session_id'])) return 'invalid session_id';
  final seq = e['seq'];
  if (seq is! int || seq < 1) return 'invalid seq';
  final ts = e['ts'];
  if (ts is! int || ts < kMinEpochMs || ts > kMaxEpochMs) return 'invalid ts';
  final purpose = e['purpose'];
  if (purpose is! String || !kPurposes.contains(purpose)) {
    return 'invalid purpose';
  }

  for (final k in const ['screen_id', 'prev_screen_id', 'layout_id', 'target_id']) {
    if (e.containsKey(k) && !isIdentifier(e[k])) return 'invalid $k';
  }
  if (e.containsKey('sensitive') && e['sensitive'] is! bool) {
    return 'invalid sensitive';
  }
  if (e.containsKey('x') && !_isUnit(e['x'])) return 'x out of range';
  if (e.containsKey('y') && !_isUnit(e['y'])) return 'y out of range';
  if (e.containsKey('x') != e.containsKey('y')) {
    return 'x and y must be both present or both absent';
  }
  if (e.containsKey('max_offset_y')) {
    final v = e['max_offset_y'];
    if (!_isFiniteNum(v) || (v as num) < 0) return 'invalid max_offset_y';
  }
  if (e.containsKey('duration_ms') && !_isNonNegInt(e['duration_ms'])) {
    return 'invalid duration_ms';
  }
  if (e.containsKey('foreground_ms') && !_isNonNegInt(e['foreground_ms'])) {
    return 'invalid foreground_ms';
  }
  if (e.containsKey('name') && !isEventName(e['name'])) return 'invalid name';
  if (e.containsKey('props')) {
    final err = validateProps(e['props']);
    if (err != null) return err;
  }
  if (e.containsKey('error_type')) {
    final v = e['error_type'];
    if (v is! String ||
        v.isEmpty ||
        _codePointLength(v) > kMaxErrorTypeLength) {
      return 'invalid error_type';
    }
  }
  if (e.containsKey('handled') && e['handled'] is! bool) {
    return 'invalid handled';
  }

  switch (type) {
    case 'screen_view':
      if (!e.containsKey('screen_id')) return 'screen_view requires screen_id';
    case 'tap':
    case 'scroll_summary':
      if (!e.containsKey('target_id')) return '$type requires target_id';
    case 'custom':
      if (!e.containsKey('name')) return 'custom requires name';
    case 'error_summary':
      if (!e.containsKey('error_type') || !e.containsKey('handled')) {
        return 'error_summary requires error_type and handled';
      }
      if (purpose != 'diagnostics') {
        return 'error_summary purpose must be diagnostics';
      }
    case 'app_background':
      if (!e.containsKey('foreground_ms')) {
        return 'app_background requires foreground_ms';
      }
  }
  return null;
}
