import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:pixelfree_analytics/pixelfree_core.dart';

/// Epoch ms the conformance runner starts at.
const int kStartMs = 1764590400000;

class FakeClock {
  FakeClock([this.nowMs = kStartMs]);
  int nowMs;
  int call() => nowMs;
  void advance(int ms) => nowMs += ms;
}

/// Mock transport. Answers [status] (default 202) unless [script] has queued
/// responses. Every attempt is recorded (JSON round-tripped, so it is also
/// proof the envelope is encodable); 2xx answers are also in [accepted].
/// Set [gate] to hold requests in flight until it is completed.
class FakeTransport implements Transport {
  int status = 202;
  Duration? retryAfter;
  final List<TransportResult> script = <TransportResult>[];
  final List<Map<String, dynamic>> attempts = <Map<String, dynamic>>[];
  final List<Map<String, dynamic>> accepted = <Map<String, dynamic>>[];
  Completer<void>? gate;
  int inFlight = 0;
  int maxInFlight = 0;
  bool throwError = false;

  @override
  Future<TransportResult> send(Map<String, dynamic> batch) async {
    inFlight++;
    maxInFlight = max(maxInFlight, inFlight);
    try {
      final copy = jsonDecode(jsonEncode(batch)) as Map<String, dynamic>;
      attempts.add(copy);
      final g = gate;
      if (g != null) await g.future;
      if (throwError) throw StateError('network down');
      final result = script.isNotEmpty
          ? script.removeAt(0)
          : TransportResult(status, retryAfter: retryAfter);
      if (result.statusCode >= 200 && result.statusCode < 300) {
        accepted.add(copy);
      }
      return result;
    } finally {
      inFlight--;
    }
  }

  List<Map<String, dynamic>> get acceptedEvents => <Map<String, dynamic>>[
        for (final b in accepted)
          for (final e in b['events'] as List<dynamic>)
            e as Map<String, dynamic>,
      ];
}

/// Storage that throws on every call (to prove the core never throws).
class ThrowingStorage implements KeyValueStorage {
  @override
  Future<String?> get(String key) => Future<String?>.error(StateError('disk'));
  @override
  Future<void> set(String key, String value) =>
      Future<void>.error(StateError('disk'));
  @override
  Future<void> remove(String key) => Future<void>.error(StateError('disk'));
}

const DeviceInfo kTestDevice =
    DeviceInfo(platform: 'other', uiToolkit: 'flutter', formFactor: 'phone');

AnalyticsConfig testConfig({
  int flushAt = 1000,
  int maxQueueSize = 1000,
  int maxBatchSize = 500,
  int sessionTimeoutMs = 1800000,
  Set<String> sensitiveScreens = const <String>{},
  List<String> networkHosts = const <String>[],
}) =>
    AnalyticsConfig(
      projectKey: 'pk_test_conformance',
      endpoint: 'https://ingest.invalid',
      appVersion: '1.0.0',
      flushAt: flushAt,
      flushIntervalMs: 0, // timer disabled in tests
      maxQueueSize: maxQueueSize,
      maxBatchSize: maxBatchSize,
      sessionTimeoutMs: sessionTimeoutMs,
      sensitiveScreens: sensitiveScreens,
      networkHosts: networkHosts,
    );

class Harness {
  Harness({
    AnalyticsConfig? config,
    KeyValueStorage? storage,
    FakeClock? clock,
    FakeTransport? transport,
  })  : clock = clock ?? FakeClock(),
        transport = transport ?? FakeTransport(),
        storage = storage ?? InMemoryStorage(),
        config = config ?? testConfig() {
    core = _build();
  }

  final FakeClock clock;
  final FakeTransport transport;
  final KeyValueStorage storage;
  final AnalyticsConfig config;
  late AnalyticsCore core;

  AnalyticsCore _build() => AnalyticsCore(
        config,
        transport: transport,
        storage: storage,
        deviceInfo: kTestDevice,
        clock: clock.call,
        random: Random(42),
      );

  /// Simulated process death: no flush, no persist-on-exit; a new instance
  /// starts from whatever is already in [storage].
  Future<void> restart() async {
    await core.idle();
    core.dispose();
    core = _build();
    await core.init();
  }

  Future<void> start({Consent? consent}) async {
    await core.init();
    if (consent != null) await core.setConsent(consent);
    await core.idle();
  }
}

const Consent kAnalyticsOnly = Consent(analytics: true);
