import 'dart:async';
import 'dart:math';

import 'package:pixelfree_analytics/pixelfree_core.dart';
import 'package:test/test.dart';

import 'support/fakes.dart';

List<int> _sizes(List<Map<String, dynamic>> batches) =>
    batches.map((b) => (b['events'] as List<dynamic>).length).toList();

void main() {
  group('queue', () {
    test('overflow drops oldest and counts', () async {
      final h = Harness(config: testConfig(maxQueueSize: 2));
      await h.start(consent: kAnalyticsOnly); // session_start
      h.core.track('a');
      h.core.track('b'); // drops session_start
      h.core.track('c'); // drops a
      expect(h.core.queueLength, 2);
      expect(h.core.droppedOverflow, 2);
      await h.core.flush();
      expect(h.transport.acceptedEvents.map((e) => e['name']), ['b', 'c']);
    });

    test('respects maxBatchSize', () async {
      final h = Harness(config: testConfig(maxBatchSize: 2));
      await h.start(consent: kAnalyticsOnly);
      for (var i = 0; i < 4; i++) {
        h.core.track('e$i');
      }
      await h.core.flush();
      expect(_sizes(h.transport.accepted), [2, 2, 1]);
    });

    test('flushAt triggers a send', () async {
      final h = Harness(config: testConfig(flushAt: 2));
      await h.start(consent: kAnalyticsOnly);
      h.core.track('a');
      await h.core.idle();
      expect(_sizes(h.transport.accepted), [2]);
    });

    test('sendOnBackground: false only saves, the next start sends', () async {
      final storage = InMemoryStorage();
      final config = testConfig().copyWith(sendOnBackground: false);
      final first = Harness(config: config, storage: storage);
      await first.start(consent: kAnalyticsOnly);
      first.core.track('bought');
      first.core.onBackground();
      await first.core.idle();
      expect(first.transport.accepted, isEmpty);
      first.core.dispose();

      final second = Harness(config: config, storage: storage);
      await second.core.init();
      await second.core.idle();
      expect(second.transport.acceptedEvents.map((e) => e['type']),
          ['session_start', 'custom', 'app_background', 'session_start']);
      expect(second.transport.accepted, hasLength(1));
    });

    test('batches never mix anon ids', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.core.track('before');
      await h.core.reset();
      h.core.track('after');
      await h.core.flush();
      final anons = h.transport.accepted.map((b) => b['anon_id']).toList();
      expect(anons.length, 2);
      expect(anons[0], isNot(anons[1]));
      expect(_sizes(h.transport.accepted), [2, 2]);
    });

    test('only one send in flight at a time', () async {
      final h = Harness(config: testConfig(maxBatchSize: 1));
      await h.start(consent: kAnalyticsOnly);
      h.core.track('a');
      h.core.track('b');
      final gate = Completer<void>();
      h.transport.gate = gate;
      final f1 = h.core.flush();
      final f2 = h.core.flush();
      await Future<void>.delayed(Duration.zero);
      expect(h.transport.attempts.length, 1);
      h.transport.gate = null;
      gate.complete();
      await Future.wait([f1, f2]);
      await h.core.idle();
      expect(h.transport.maxInFlight, 1);
      expect(_sizes(h.transport.accepted), [1, 1, 1]);
    });
  });

  group('retry', () {
    test('failed batch is resent with the same batch_id and event ids',
        () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.core.track('a');
      h.transport.status = 503;
      await h.core.flush();
      h.transport.status = 202;
      await h.core.flush();
      expect(h.transport.attempts.length, 2);
      final first = h.transport.attempts[0];
      final second = h.transport.attempts[1];
      expect(second['batch_id'], first['batch_id']);
      expect(
        (second['events'] as List<dynamic>)
            .map((e) => (e as Map<String, dynamic>)['id']),
        (first['events'] as List<dynamic>)
            .map((e) => (e as Map<String, dynamic>)['id']),
      );
      expect(h.core.queueLength, 0);
    });

    test('network exception is transient', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.transport.throwError = true;
      await h.core.flush();
      expect(h.core.queueLength, 1);
      h.transport.throwError = false;
      await h.core.flush();
      expect(h.core.queueLength, 0);
    });

    test('automatic triggers honour backoff; flush and lifecycle do not',
        () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.transport.status = 503;
      await h.core.flush(); // failure #1 → backoff 500..1000 ms
      expect(h.transport.attempts.length, 1);

      h.core.track('inside_backoff'); // automatic trigger inside backoff window
      await h.core.idle();
      expect(h.transport.attempts.length, 1);

      // Network is back. Backgrounding sends now, without waiting out backoff.
      h.transport.status = 202;
      h.core.onBackground();
      await h.core.idle();
      // Retry of the failed batch, then a new one (inside_backoff, app_background).
      expect(h.transport.attempts.length, 3);
      expect(h.transport.attempts[1]['batch_id'],
          h.transport.attempts[0]['batch_id']); // retry of the same batch
      expect(h.core.queueLength, 0);
    });

    test('opening the app after a failed upload retries immediately', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.transport.status = 503;
      h.core.onBackground(); // offline: fails, backoff starts
      await h.core.idle();
      expect(h.transport.attempts.length, 1);
      h.transport.status = 202;
      h.core.onForeground(); // still inside backoff, but reopening retries
      await h.core.idle();
      expect(h.transport.attempts.length, greaterThanOrEqualTo(2));
      expect(h.transport.attempts[1]['batch_id'],
          h.transport.attempts[0]['batch_id']);
    });

    test('backoff grows exponentially with jitter and caps at 5 min', () {
      final r = Random(1);
      for (var attempt = 1; attempt <= 15; attempt++) {
        final nominal = min(300000, 1000 * (1 << (attempt - 1)));
        for (var i = 0; i < 50; i++) {
          final d = computeBackoffMs(attempt, r);
          expect(d, inInclusiveRange(nominal ~/ 2, nominal));
        }
      }
      expect(computeBackoffMs(1000, r), lessThanOrEqualTo(300000));
    });
  });

  group('server responses', () {
    test('400 drops the batch and counts it', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.core.track('a');
      h.transport.script.add(const TransportResult(400));
      await h.core.flush();
      expect(h.core.queueLength, 0);
      expect(h.core.droppedByServer, 2);
      expect(h.transport.accepted, isEmpty);
    });

    test('401 drops and pauses sending', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.transport.script.add(const TransportResult(401));
      await h.core.flush();
      expect(h.core.isSendingPaused, isTrue);
      h.core.track('later');
      await h.core.flush();
      expect(h.transport.attempts.length, 1);
      expect(h.core.queueLength, 1);
    });

    test('413 splits the batch in half with new batch ids', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.core.track('a');
      h.core.track('b');
      h.core.track('c'); // 4 events incl. session_start
      h.transport.script.add(const TransportResult(413));
      await h.core.flush();
      expect(_sizes(h.transport.attempts), [4, 2, 2]);
      final ids = h.transport.attempts.map((b) => b['batch_id']).toSet();
      expect(ids.length, 3);
      expect(h.transport.acceptedEvents.length, 4);
    });

    test('413 on a single event drops it', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.transport.script.add(const TransportResult(413));
      await h.core.flush();
      expect(h.core.queueLength, 0);
      expect(h.core.droppedByServer, 1);
    });

    test('429 respects Retry-After even for explicit flush', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.transport.script
          .add(const TransportResult(429, retryAfter: Duration(seconds: 10)));
      await h.core.flush();
      await h.core.flush();
      expect(h.transport.attempts.length, 1);
      h.clock.advance(10000);
      await h.core.flush();
      expect(h.transport.attempts.length, 2);
      expect(h.core.queueLength, 0);
    });
  });

  group('consent & persistence', () {
    test('consent and anon id survive restart; stored grant starts a session',
        () async {
      final storage = InMemoryStorage();
      final h1 = Harness(storage: storage);
      await h1.start(
          consent: const Consent(analytics: true, diagnostics: true));
      final anon = h1.core.anonId;
      expect(anon, isNotNull);

      final h2 = Harness(storage: storage);
      await h2.core.init();
      expect(
          h2.core.consent, const Consent(analytics: true, diagnostics: true));
      expect(h2.core.anonId, anon);
      await h2.core.flush();
      // h1 never flushed: its session_start was persisted and is delivered
      // first, followed by the new session h2 started from the stored grant.
      final events = h2.transport.acceptedEvents;
      expect(events.map((e) => e['type']), ['session_start', 'session_start']);
      expect(events[0]['session_id'], isNot(events[1]['session_id']));
      expect(h2.transport.accepted.every((b) => b['anon_id'] == anon), isTrue);
    });

    test('diagnostics revoke purges queued errors only', () async {
      final h = Harness();
      await h.start(consent: const Consent(analytics: true, diagnostics: true));
      h.core.captureError('StateError', handled: true);
      h.core.track('kept');
      await h.core.setConsent(kAnalyticsOnly);
      await h.core.flush();
      expect(h.transport.acceptedEvents.map((e) => e['type']),
          ['session_start', 'custom']);
    });

    test('all revoked keeps anon id until reset', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      final anon = h.core.anonId;
      await h.core.setConsent(Consent.none);
      expect(h.core.anonId, anon);
      await h.core.reset();
      expect(h.core.anonId, isNull);
    });

    test('never throws when storage fails', () async {
      final h = Harness(storage: ThrowingStorage());
      await h.core.init();
      await h.core.setConsent(kAnalyticsOnly);
      h.core.screen('home');
      await h.core.reset();
      await h.core.flush();
      await h.core.idle();
      expect(h.transport.acceptedEvents, isNotEmpty);
    });

    test('invalid input never throws and is counted', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.core.track('Bad Name');
      h.core.tap('ok', x: double.nan, y: 0.1);
      h.core.scroll('s', maxOffsetY: -5, durationMs: 1);
      expect(h.core.droppedInvalid, 3);
      expect(h.core.queueLength, 1);
    });

    test('calls after dispose are no-ops', () async {
      final h = Harness();
      await h.start(consent: kAnalyticsOnly);
      h.core.dispose();
      h.core.track('x');
      await h.core.flush();
      expect(h.transport.attempts, isEmpty);
    });
  });
}
