// Conformance runner for protocol/fixtures/conformance/scenarios.v1.json.
//
// Uses only package:test + the pure-Dart core, so it runs under either
// `flutter test` or `dart test` (from packages/flutter/).

import 'dart:convert';
import 'dart:io';

import 'package:pixelfree_analytics/pixelfree_core.dart';
import 'package:test/test.dart';

import 'support/fakes.dart';

const String _absent = r'$absent';
const String _sessionKey = r'$session';
const String _anonKey = r'$anon';

File _findScenarios(String name) {
  final rel = 'protocol/fixtures/conformance/$name';
  // `flutter test` / `dart test` run with the package root as cwd.
  final candidates = <String>[
    '../../$rel',
    '../../../$rel',
    rel,
  ];
  for (final c in candidates) {
    final f = File(c);
    if (f.existsSync()) return f;
  }
  throw StateError(
      'Could not find $rel from ${Directory.current.path}; run tests from packages/flutter/.');
}

AnalyticsConfig _configFor(Map<String, dynamic> overrides) {
  // Runner defaults from fixtures/conformance/README.md, merged with the
  // scenario's config. Timer-based flushing is disabled.
  return AnalyticsConfig(
    projectKey: (overrides['projectKey'] as String?) ?? 'pk_test_conformance',
    endpoint: 'https://ingest.invalid',
    appVersion: (overrides['appVersion'] as String?) ?? '1.0.0',
    flushAt: (overrides['flushAt'] as int?) ?? 1000,
    flushIntervalMs: 0,
    maxQueueSize: (overrides['maxQueueSize'] as int?) ?? 1000,
    maxBatchSize: (overrides['maxBatchSize'] as int?) ?? 500,
    sessionTimeoutMs: (overrides['sessionTimeoutMs'] as int?) ?? 1800000,
    sensitiveScreens: <String>{
      ...((overrides['sensitiveScreens'] as List<dynamic>?) ??
              const <dynamic>[])
          .cast<String>(),
    },
    networkHosts: <String>[
      ...((overrides['networkHosts'] as List<dynamic>?) ?? const <dynamic>[])
          .cast<String>(),
    ],
  );
}

double? _toDouble(Object? v) => v == null ? null : (v as num).toDouble();

Future<void> _runStep(Map<String, dynamic> step, Harness h) async {
  final core = h.core;
  final op = step['op'] as String;
  switch (op) {
    case 'set_consent':
      await core.setConsent(Consent(
        analytics: step['analytics'] == true,
        diagnostics: step['diagnostics'] == true,
        replay: step['replay'] == true,
      ));
    case 'screen':
      core.screen(step['screen_id'] as String,
          layoutId: step['layout_id'] as String?);
    case 'tap':
      core.tap(step['target_id'] as String,
          x: _toDouble(step['x']),
          y: _toDouble(step['y']),
          hit: step['node'] == null
              ? null
              : TreeHit(
                  node: step['node'] as String,
                  nx: _toDouble(step['nx'])!,
                  ny: _toDouble(step['ny'])!,
                  treeHash: step['tree_hash'] as String,
                ));
    case 'tree':
      core.screenTree(
          (step['viewport'] as Map<String, dynamic>).cast<String, Object?>(),
          <Map<String, Object?>>[
            for (final n in step['nodes'] as List<dynamic>)
              (n as Map<String, dynamic>).cast<String, Object?>(),
          ]);
    case 'scroll_sample':
      core.scrollSample(step['screen_id'] as String, step['node'] as String,
          (step['started_at'] as num).toInt(), <List<double>>[
        for (final s in step['samples'] as List<dynamic>)
          <double>[
            for (final v in s as List<dynamic>) (v as num).toDouble(),
          ],
      ]);
    case 'scroll':
      core.scroll(step['target_id'] as String,
          maxOffsetY: (step['max_offset_y'] as num).toDouble(),
          durationMs: (step['duration_ms'] as num).toInt());
    case 'track':
      final props = step['props'];
      core.track(step['name'] as String,
          props == null ? null : Map<String, Object?>.from(props as Map));
    case 'error':
      core.captureError(step['error_type'] as String,
          handled: step['handled'] as bool);
    case 'background':
      core.onBackground();
    case 'foreground':
      core.onForeground();
    case 'advance_time':
      h.clock.advance((step['ms'] as num).toInt());
    case 'network':
      final mode = step['mode'] as String;
      h.transport.status = mode == 'ok' ? 202 : 503;
    case 'flush':
      await core.flush();
    case 'reset':
      await core.reset();
    case 'layout':
      final vp = step['viewport'] as Map<String, dynamic>;
      core.layout(
        viewportWidth: (vp['w'] as num).toDouble(),
        viewportHeight: (vp['h'] as num).toDouble(),
        nodes: <LayoutNode>[
          for (final n in step['nodes'] as List<dynamic>)
            LayoutNode(
              id: (n as Map<String, dynamic>)['id'] as String,
              kind: n['kind'] as String,
              x: (n['x'] as num).toDouble(),
              y: (n['y'] as num).toDouble(),
              w: (n['w'] as num).toDouble(),
              h: (n['h'] as num).toDouble(),
            ),
        ],
      );
    case 'request':
      core.request(step['method'] as String, step['url'] as String,
          (step['status'] as num).toInt(), step['duration_ms'] as num);
    case 'startup':
      core.startup(step['duration_ms'] as num, step['start_kind'] as String);
    case 'frames':
      core.frames(
          (step['frames'] as num).toInt(),
          (step['slow_frames'] as num).toInt(),
          (step['frozen_frames'] as num).toInt(),
          step['duration_ms'] as num);
    case 'restart':
      await h.restart();
      return;
    default:
      fail('unknown op "$op"');
  }
  // Wait for any send triggered by this step.
  await core.idle();
}

/// Bidirectional label ↔ id binding for `$session` / `$anon`.
class _Labels {
  _Labels(this.kind);
  final String kind;
  final Map<String, String> _byLabel = <String, String>{};
  final Map<String, String> _byId = <String, String>{};

  void bind(String label, Object? id, String where) {
    expect(id, isA<String>(), reason: '$where: missing $kind id');
    final value = id as String;
    final known = _byLabel[label];
    if (known != null) {
      expect(value, known,
          reason: '$where: $kind label "$label" should be $known');
    } else {
      final other = _byId[value];
      expect(other, isNull,
          reason:
              '$where: $kind id already bound to label "$other", not "$label"');
      _byLabel[label] = value;
      _byId[value] = label;
    }
  }
}

void _matchValue(Object? expected, Object? actual, String where) {
  if (expected is Map) {
    expect(actual, isA<Map<dynamic, dynamic>>(),
        reason: '$where: expected object');
    final act = actual as Map<dynamic, dynamic>;
    expected.forEach((k, v) {
      if (v == _absent) {
        expect(act.containsKey(k), isFalse, reason: '$where.$k must be absent');
      } else {
        expect(act.containsKey(k), isTrue, reason: '$where.$k missing');
        _matchValue(v, act[k], '$where.$k');
      }
    });
  } else if (expected is List) {
    expect(actual, isA<List<dynamic>>(), reason: '$where: expected array');
    final act = actual as List<dynamic>;
    expect(act.length, expected.length, reason: '$where: array length');
    for (var i = 0; i < expected.length; i++) {
      _matchValue(expected[i], act[i], '$where[$i]');
    }
  } else if (expected is num) {
    expect(actual, isA<num>(), reason: '$where: expected number');
    expect((actual as num) == expected, isTrue,
        reason: '$where: expected $expected, got $actual');
  } else {
    expect(actual, expected, reason: where);
  }
}

Future<void> runScenario(Map<String, dynamic> scenario) async {
  final name = scenario['name'] as String;
  final config = _configFor(
      (scenario['config'] as Map<String, dynamic>?) ?? <String, dynamic>{});
  final h = Harness(config: config);
  await h.core.init();
  await h.core.idle();

  for (final step in (scenario['steps'] as List<dynamic>)) {
    await _runStep(step as Map<String, dynamic>, h);
  }

  // Final flush with the network forced to ok.
  h.transport.status = 202;
  await h.core.flush();
  await h.core.idle();

  final expectBlock = scenario['expect'] as Map<String, dynamic>;
  final expectedEvents = expectBlock['events'] as List<dynamic>;
  final batches = h.transport.accepted;

  // Flatten delivered events, remembering each one's envelope.
  final delivered = <(Map<String, dynamic>, Map<String, dynamic>)>[];
  for (final b in batches) {
    for (final e in b['events'] as List<dynamic>) {
      delivered.add((e as Map<String, dynamic>, b));
    }
  }

  // No event id delivered twice.
  final ids = delivered.map((d) => d.$1['id']).toList();
  expect(ids.toSet().length, ids.length,
      reason: '$name: an event id was delivered twice');

  expect(delivered.length, expectedEvents.length,
      reason:
          '$name: delivered ${delivered.map((d) => d.$1['type']).toList()}');

  final sessions = _Labels('session');
  final anons = _Labels('anon');
  for (var i = 0; i < expectedEvents.length; i++) {
    final exp = expectedEvents[i] as Map<String, dynamic>;
    final (event, envelope) = delivered[i];
    final where = '$name events[$i]';
    exp.forEach((key, value) {
      if (key == _sessionKey) {
        sessions.bind(value as String, event['session_id'], where);
      } else if (key == _anonKey) {
        anons.bind(value as String, envelope['anon_id'], where);
      } else if (value == _absent) {
        expect(event.containsKey(key), isFalse,
            reason: '$where.$key must be absent');
      } else {
        expect(event.containsKey(key), isTrue, reason: '$where.$key missing');
        _matchValue(value, event[key], '$where.$key');
      }
    });
  }

  final sizes = expectBlock['batch_sizes'] as List<dynamic>?;
  if (sizes != null) {
    expect(
      batches.map((b) => (b['events'] as List<dynamic>).length).toList(),
      sizes.map((s) => (s as num).toInt()).toList(),
      reason: '$name: batch_sizes',
    );
  }

  final envelope = expectBlock['envelope'] as Map<String, dynamic>?;
  if (envelope != null) {
    for (var i = 0; i < batches.length; i++) {
      _matchValue(envelope, batches[i], '$name batch[$i]');
    }
  }

  // Every accepted envelope must also pass the local event validator.
  for (final b in batches) {
    for (final e in b['events'] as List<dynamic>) {
      expect(validateEvent(Map<String, Object?>.from(e as Map)), isNull,
          reason: '$name: delivered event fails schema: $e');
    }
    expect(b['protocol_version'], 1);
    expect(isUuid(b['batch_id']), isTrue);
    expect(isUuid(b['anon_id']), isTrue);
    expect((b['device'] as Map<String, dynamic>)['ui_toolkit'], 'flutter');
  }

  h.core.dispose();
}

void main() {
  final scenarios = <dynamic>[
    for (final f in const ['scenarios.v1.json', 'scenarios.v1_1.json'])
      ...jsonDecode(_findScenarios(f).readAsStringSync()) as List<dynamic>,
  ];

  group('conformance v1', () {
    for (final s in scenarios) {
      final scenario = s as Map<String, dynamic>;
      test(scenario['name'] as String, () => runScenario(scenario));
    }
  });
}
