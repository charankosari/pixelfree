// Local mirror of protocol/schema/batch.v1.schema.json (`$defs/event`).
//
// An event that fails validation is dropped entirely (protocol §5b) — never
// truncated or partially sent.

import 'layout.dart';
import 'tree.dart' show kMaxTreeNodes, kTreeKinds;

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
  'layout_keyframe',
  'screen_tree',
  'scroll_sample',
  'request_summary',
  'startup_summary',
  'frame_summary',
};

const Set<String> _methods = <String>{
  'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER', //
};
const Set<String> _startKinds = <String>{'cold', 'warm'};
final RegExp _hostRe = RegExp(r'^[a-z0-9.-]{1,253}$');
final RegExp _routeRe = RegExp(r'^/[A-Za-z0-9_.:/-]{0,127}$');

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
  'viewport',
  'nodes',
  'method',
  'host',
  'route',
  'status_class',
  'start_kind',
  'frames',
  'slow_frames',
  'frozen_frames',
  'tree_hash',
  'node',
  'nx',
  'ny',
  'samples',
};

const Set<String> _viewportKeys = <String>{'w', 'h'};
const Set<String> _nodeKeys = <String>{'id', 'kind', 'x', 'y', 'w', 'h'};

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

bool _inRange(Object? v, num lo, num hi) =>
    _isFiniteNum(v) && (v as num) >= lo && v <= hi;

/// Validates a `layout_keyframe` `viewport` object (`{w, h}`, logical px,
/// each > 0 and ≤ 10000). Returns an error string or null.
String? validateViewport(Object? viewport) {
  if (viewport is! Map) return 'viewport must be an object';
  for (final k in viewport.keys) {
    if (!_viewportKeys.contains(k)) return 'unknown viewport field "$k"';
  }
  for (final k in _viewportKeys) {
    final v = viewport[k];
    if (!_isFiniteNum(v) || (v as num) <= 0 || v > kMaxViewportDimension) {
      return 'invalid viewport.$k';
    }
  }
  return null;
}

/// Validates one layout node (`$defs/layout_node`).
String? validateLayoutNode(Object? node) {
  if (node is! Map) return 'node must be an object';
  for (final k in node.keys) {
    if (!_nodeKeys.contains(k)) return 'unknown node field "$k"';
  }
  if (!isIdentifier(node['id'])) return 'invalid node id';
  final kind = node['kind'];
  if (kind is! String || !kLayoutNodeKinds.contains(kind)) {
    return 'invalid node kind';
  }
  if (!_inRange(node['x'], -10, 10)) return 'node x out of range';
  if (!_inRange(node['y'], -10, 10)) return 'node y out of range';
  if (!_inRange(node['w'], 0, 10)) return 'node w out of range';
  if (!_inRange(node['h'], 0, 10)) return 'node h out of range';
  return null;
}

/// Validates a `layout_keyframe` `nodes` array (1..200 valid nodes).
String? validateLayoutNodes(Object? nodes) {
  if (nodes is! List) return 'nodes must be an array';
  if (nodes.isEmpty) return 'nodes is empty';
  if (nodes.length > kMaxLayoutNodes) {
    return 'more than $kMaxLayoutNodes nodes';
  }
  for (var i = 0; i < nodes.length; i++) {
    final err = validateLayoutNode(nodes[i]);
    if (err != null) return 'nodes[$i]: $err';
  }
  return null;
}

final RegExp _colorRe = RegExp(r'^#[0-9a-f]{8}$');
final RegExp _hashRe = RegExp(r'^[0-9a-f]{16}$');
const List<String> _treeRequired = <String>['id', 'p', 'k', 'x', 'y', 'w', 'h'];
const double _maxScrollPx = 1000000;

bool _intIn(Object? v, int lo, int hi) => v is int && v >= lo && v <= hi;

bool _validTreeField(Object? key, Object? v) => switch (key) {
      'id' => isIdentifier(v),
      'p' => _intIn(v, -1, kMaxTreeNodes - 1),
      'k' => kTreeKinds.contains(v),
      'x' || 'y' => _inRange(v, -100000, 100000),
      'w' || 'h' => _inRange(v, 0, 100000),
      'bg' || 'fg' || 'bc' => v is String && _colorRe.hasMatch(v),
      'r' => _inRange(v, 0, 10000),
      'bw' || 'fs' => _inRange(v, 0, 1000),
      'fw' => _intIn(v, 100, 900),
      'ta' => v == 'l' || v == 'c' || v == 'r',
      'ln' => _intIn(v, 0, 10000),
      'lw' || 'o' => _isUnit(v),
      'cw' || 'ch' => _inRange(v, 0, _maxScrollPx),
      'sx' || 'sy' => _inRange(v, -_maxScrollPx, _maxScrollPx),
      'm' => v is bool,
      _ => false,
    };

/// Validates a `screen_tree` `nodes` array (protocol §4e): exactly one root,
/// parents before children, known fields only.
String? validateTreeNodes(Object? nodes) {
  if (nodes is! List) return 'nodes must be an array';
  if (nodes.isEmpty) return 'nodes is empty';
  if (nodes.length > kMaxTreeNodes) return 'more than $kMaxTreeNodes nodes';
  for (var i = 0; i < nodes.length; i++) {
    final n = nodes[i];
    if (n is! Map) return 'nodes[$i]: must be an object';
    for (final k in _treeRequired) {
      if (n[k] == null) return 'nodes[$i]: requires $k';
    }
    for (final e in n.entries) {
      if (!_validTreeField(e.key, e.value)) {
        return 'nodes[$i]: invalid "${e.key}"';
      }
    }
    final p = n['p'] as int;
    if (i == 0 ? p != -1 : p < 0 || p >= i) return 'nodes[$i]: invalid parent';
  }
  return null;
}

bool _validSamples(Object? v) =>
    v is List &&
    v.isNotEmpty &&
    v.length <= 50 &&
    v.every((s) =>
        s is List &&
        s.length == 3 &&
        s.every((n) => _inRange(n, -_maxScrollPx, _maxScrollPx)));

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

  for (final k in const [
    'screen_id',
    'prev_screen_id',
    'layout_id',
    'target_id'
  ]) {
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
  if (e.containsKey('viewport')) {
    final err = validateViewport(e['viewport']);
    if (err != null) return err;
  }
  if (e.containsKey('nodes')) {
    final err = type == 'screen_tree'
        ? validateTreeNodes(e['nodes'])
        : validateLayoutNodes(e['nodes']);
    if (err != null) return err;
  }
  if (e.containsKey('tree_hash')) {
    final v = e['tree_hash'];
    if (v is! String || !_hashRe.hasMatch(v)) return 'invalid tree_hash';
  }
  if (e.containsKey('node') && !isIdentifier(e['node'])) return 'invalid node';
  if (e.containsKey('nx') && !_isUnit(e['nx'])) return 'nx out of range';
  if (e.containsKey('ny') && !_isUnit(e['ny'])) return 'ny out of range';
  if (e.containsKey('samples') && !_validSamples(e['samples'])) {
    return 'invalid samples';
  }

  if (e.containsKey('method') && !_methods.contains(e['method'])) {
    return 'invalid method';
  }
  if (e.containsKey('host')) {
    final v = e['host'];
    if (v is! String || !_hostRe.hasMatch(v)) return 'invalid host';
  }
  if (e.containsKey('route')) {
    final v = e['route'];
    if (v is! String || !_routeRe.hasMatch(v)) return 'invalid route';
  }
  if (e.containsKey('status_class')) {
    final v = e['status_class'];
    if (v is! int || v < 0 || v > 5) return 'invalid status_class';
  }
  if (e.containsKey('start_kind') && !_startKinds.contains(e['start_kind'])) {
    return 'invalid start_kind';
  }
  for (final k in const ['frames', 'slow_frames', 'frozen_frames']) {
    if (e.containsKey(k) && !_isNonNegInt(e[k])) return 'invalid $k';
  }

  switch (type) {
    case 'request_summary':
      for (final k in const [
        'method',
        'host',
        'route',
        'status_class',
        'duration_ms'
      ]) {
        if (!e.containsKey(k)) return 'request_summary requires $k';
      }
      if (purpose != 'diagnostics') {
        return 'request_summary purpose must be diagnostics';
      }
    case 'startup_summary':
      if (!e.containsKey('duration_ms') || !e.containsKey('start_kind')) {
        return 'startup_summary requires duration_ms and start_kind';
      }
      if (purpose != 'diagnostics') {
        return 'startup_summary purpose must be diagnostics';
      }
    case 'frame_summary':
      for (final k in const [
        'screen_id',
        'frames',
        'slow_frames',
        'frozen_frames',
        'duration_ms'
      ]) {
        if (!e.containsKey(k)) return 'frame_summary requires $k';
      }
      if (purpose != 'diagnostics') {
        return 'frame_summary purpose must be diagnostics';
      }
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
    case 'layout_keyframe':
      if (!e.containsKey('screen_id') ||
          !e.containsKey('viewport') ||
          !e.containsKey('nodes')) {
        return 'layout_keyframe requires screen_id, viewport and nodes';
      }
      if (purpose != 'replay') {
        return 'layout_keyframe purpose must be replay';
      }
    case 'screen_tree':
      for (final k in const ['screen_id', 'tree_hash', 'viewport', 'nodes']) {
        if (!e.containsKey(k)) return 'screen_tree requires $k';
      }
      if (purpose != 'replay') return 'screen_tree purpose must be replay';
    case 'scroll_sample':
      for (final k in const ['screen_id', 'node', 'samples']) {
        if (!e.containsKey(k)) return 'scroll_sample requires $k';
      }
      if (purpose != 'replay') return 'scroll_sample purpose must be replay';
    case 'app_background':
      if (!e.containsKey('foreground_ms')) {
        return 'app_background requires foreground_ms';
      }
  }
  return null;
}
