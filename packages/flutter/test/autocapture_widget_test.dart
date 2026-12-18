// Auto-captured taps (protocol §4c), the http client wrapper and the
// startup / frame monitor (protocol §4d).

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pixelfree_analytics/pixelfree_analytics.dart';

import 'support/fakes.dart';

/// Logical 400 x 800 view (physical 800 x 1600 @ 2x).
void _setView(WidgetTester tester) {
  tester.view.physicalSize = const Size(800, 1600);
  tester.view.devicePixelRatio = 2.0;
  addTearDown(tester.view.reset);
}

Future<List<Map<String, dynamic>>> _sent(Harness h, String type) async {
  await h.core.flush();
  return h.transport.acceptedEvents.where((e) => e['type'] == type).toList();
}

/// A screen with a large card containing a small button, plus an
/// explicitly tracked AnalyticsTap, under a root tap observer.
Widget _screen(AnalyticsCore core, {bool enabled = true}) => Directionality(
      textDirection: TextDirection.ltr,
      child: PixelfreeTapObserver(
        core: core,
        enabled: enabled,
        child: PixelfreeLayoutScope(
          screenId: 'product',
          core: core,
          child: Stack(children: [
            Positioned(
              left: 0,
              top: 0,
              width: 400,
              height: 400,
              child: PixelfreeNode(
                id: 'card',
                kind: 'card',
                child: Stack(children: [
                  Positioned(
                    left: 100,
                    top: 100,
                    width: 100,
                    height: 50,
                    child: PixelfreeNode(
                        id: 'buy',
                        kind: 'button',
                        child: const SizedBox.expand()),
                  ),
                ]),
              ),
            ),
            Positioned(
              left: 0,
              top: 500,
              width: 400,
              height: 60,
              child: AnalyticsTap(
                targetId: 'cta',
                core: core,
                child: const SizedBox.expand(),
              ),
            ),
          ]),
        ),
      ),
    );

Future<Harness> _harness(Consent consent) async {
  final h = Harness();
  await h.start(consent: consent);
  h.core.screen('product');
  return h;
}

void main() {
  group('PixelfreeTapObserver', () {
    testWidgets('resolves the smallest registered node containing the tap',
        (tester) async {
      _setView(tester);
      final h = await _harness(kAnalyticsOnly);
      await tester.pumpWidget(_screen(h.core));

      await tester.tapAt(const Offset(150, 125)); // inside buy (and card)
      await tester.tapAt(const Offset(350, 350)); // card only

      final taps = await _sent(h, 'tap');
      expect(taps.map((t) => t['target_id']), ['buy', 'card']);
      // No replay consent => no coordinates.
      expect(taps.first.containsKey('x'), isFalse);
    });

    testWidgets('falls back to the 8x16 grid id, with coords under replay',
        (tester) async {
      _setView(tester);
      final h = await _harness(const Consent(analytics: true, replay: true));
      await tester.pumpWidget(_screen(h.core));

      await tester.tapAt(const Offset(10, 790)); // x .025, y .9875
      await tester.tapAt(const Offset(399, 450)); // x .9975, y .5625

      final taps = await _sent(h, 'tap');
      expect(taps.map((t) => t['target_id']), ['auto:c0r15', 'auto:c7r9']);
      expect(taps.first['x'], closeTo(0.025, 1e-9));
      expect(taps.first['y'], closeTo(0.9875, 1e-9));
    });

    testWidgets('ignores drags and long presses', (tester) async {
      _setView(tester);
      final h = await _harness(kAnalyticsOnly);
      await tester.pumpWidget(_screen(h.core));

      await tester.dragFrom(const Offset(150, 125), const Offset(0, 40));
      final g = await tester.startGesture(const Offset(150, 125));
      await g.up(timeStamp: const Duration(milliseconds: 700));
      // Just inside both thresholds: still a tap.
      final ok = await tester.startGesture(const Offset(150, 125));
      await ok.moveBy(const Offset(6, 6)); // 8.5 px
      await ok.up(timeStamp: const Duration(milliseconds: 500));

      final taps = await _sent(h, 'tap');
      expect(taps.map((t) => t['target_id']), ['buy']);
    });

    testWidgets('an AnalyticsTap tap is not counted twice', (tester) async {
      _setView(tester);
      final h = await _harness(kAnalyticsOnly);
      await tester.pumpWidget(_screen(h.core));

      await tester.tapAt(const Offset(200, 530)); // on the AnalyticsTap
      await tester.tapAt(const Offset(200, 530));

      final taps = await _sent(h, 'tap');
      expect(taps.map((t) => t['target_id']), ['cta', 'cta']);
    });

    testWidgets('nothing without analytics consent or when disabled',
        (tester) async {
      _setView(tester);
      final h = await _harness(const Consent(diagnostics: true));
      await tester.pumpWidget(_screen(h.core));
      await tester.tapAt(const Offset(150, 125));
      expect(await _sent(h, 'tap'), isEmpty);

      final h2 = await _harness(kAnalyticsOnly);
      await tester.pumpWidget(_screen(h2.core, enabled: false));
      await tester.tapAt(const Offset(150, 125));
      expect(await _sent(h2, 'tap'), isEmpty);
    });

    testWidgets('multi-touch is not a tap', (tester) async {
      _setView(tester);
      final h = await _harness(kAnalyticsOnly);
      await tester.pumpWidget(_screen(h.core));
      final a = await tester.startGesture(const Offset(150, 125), pointer: 1);
      final b = await tester.startGesture(const Offset(300, 300), pointer: 2);
      await a.up();
      await b.up();
      expect(await _sent(h, 'tap'), isEmpty);
    });

    test('gridTargetId clamps to the last cell', () {
      expect(gridTargetId(1, 1), 'auto:c7r15');
      expect(gridTargetId(0, 0), 'auto:c0r0');
      expect(gridTargetId(0.5, 0.5), 'auto:c4r8');
    });
  });

  group('PixelfreeHttpClient', () {
    Future<Harness> start(
        {Consent consent = const Consent(diagnostics: true)}) async {
      final h = Harness(
          config: testConfig(networkHosts: ['api.shop.com', 'ingest.invalid']));
      await h.start(consent: consent);
      return h;
    }

    test('records allowlisted requests with a templated route only', () async {
      final h = await start();
      final seen = <Uri>[];
      final client = PixelfreeHttpClient(
        MockClient((req) async {
          seen.add(req.url);
          return http.Response(
              '{"secret":true}', req.url.host == 'api.shop.com' ? 404 : 200);
        }),
        h.core,
      );
      final res = await client.get(
          Uri.parse('https://api.shop.com/v1/users/42/orders?token=abc'),
          headers: {'Authorization': 'Bearer x'});
      expect(res.body, '{"secret":true}'); // response untouched
      await client.post(Uri.parse('https://other.com/collect'), body: 'x');
      // The SDK's own endpoint is never summarized, even if allowlisted.
      await client.get(Uri.parse('https://ingest.invalid/v1/events/batch'));
      expect(seen, hasLength(3));

      final events = await _sent(h, 'request_summary');
      expect(events, hasLength(1));
      final e = events.single;
      expect(e['method'], 'GET');
      expect(e['host'], 'api.shop.com');
      expect(e['route'], '/v1/users/:id/orders');
      expect(e['status_class'], 4);
      expect(e['duration_ms'], isA<int>());
      expect(e.toString(), isNot(contains('token')));
      expect(e.toString(), isNot(contains('Bearer')));
    });

    test('a thrown error is recorded as status class 0 and rethrown', () async {
      final h = await start();
      final client = PixelfreeHttpClient(
        MockClient((req) async => throw http.ClientException('offline')),
        h.core,
      );
      await expectLater(client.get(Uri.parse('https://api.shop.com/x')),
          throwsA(isA<http.ClientException>()));
      final events = await _sent(h, 'request_summary');
      expect(events.single['status_class'], 0);
    });

    test('nothing without diagnostics consent', () async {
      final h = await start(consent: kAnalyticsOnly);
      final client = PixelfreeHttpClient(
          MockClient((req) async => http.Response('', 200)), h.core);
      await client.get(Uri.parse('https://api.shop.com/x'));
      expect(await _sent(h, 'request_summary'), isEmpty);
    });
  });

  /// The singleton must be shut down inside the fake-async test body: a
  /// tearDown runs outside that zone and would never see its futures settle.
  void sdkWidgets(String name, Future<void> Function(WidgetTester) body) =>
      testWidgets(name, (tester) async {
        try {
          await body(tester);
        } finally {
          await Pixelfree.shutdown();
        }
      });

  group('startup & frames (Pixelfree singleton)', () {
    late FakeTransport transport;

    Future<void> setUpSdk({Consent? consent}) async {
      transport = FakeTransport();
      await Pixelfree.setup(
        testConfig(),
        transport: transport,
        storage: InMemoryStorage(),
        deviceInfo: kTestDevice,
        captureErrors: false,
      );
      if (consent != null) await Pixelfree.setConsent(consent);
    }

    Future<List<Map<String, dynamic>>> sent(String type) async {
      await Pixelfree.flush();
      return transport.acceptedEvents.where((e) => e['type'] == type).toList();
    }

    const both = Consent(analytics: true, diagnostics: true);

    sdkWidgets('frame_summary for the previous screen on screen change',
        (tester) async {
      await setUpSdk(consent: both);
      final perf = Pixelfree.debugPerformance!;
      Pixelfree.screen('home');
      await tester.pump();
      perf.addFrameDurations(const [
        Duration(milliseconds: 8),
        Duration(milliseconds: 20), // slow
        Duration(milliseconds: 800), // slow + frozen
      ]);
      Pixelfree.screen('home'); // same screen: visit continues
      perf.addFrameDurations(const [Duration(milliseconds: 10)]);
      Pixelfree.screen('cart');
      Pixelfree.screen('checkout'); // no frames on cart => nothing

      final frames = await sent('frame_summary');
      expect(frames, hasLength(1));
      expect(frames.single['screen_id'], 'home');
      expect(frames.single['frames'], 4);
      expect(frames.single['slow_frames'], 2);
      expect(frames.single['frozen_frames'], 1);
      expect(frames.single['duration_ms'], isA<int>());
    });

    sdkWidgets('frame_summary on background, via the navigator observer',
        (tester) async {
      await setUpSdk(consent: both);
      await tester.pumpWidget(WidgetsApp(
        color: const Color(0xFF000000),
        navigatorObservers: [PixelfreeNavigatorObserver()],
        onGenerateRoute: (s) => PageRouteBuilder<void>(
          settings: s,
          pageBuilder: (_, __, ___) => const SizedBox(),
        ),
        initialRoute: 'feed',
      ));
      Pixelfree.debugPerformance!
          .addFrameDurations(const [Duration(milliseconds: 5)]);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      final frames = await sent('frame_summary');
      expect(frames.single['screen_id'], 'feed');
      expect(frames.single['frames'], 1);
      // Emitted before app_background so it rides the background flush.
      final types = transport.acceptedEvents.map((e) => e['type']).toList();
      expect(types.indexOf('frame_summary'),
          lessThan(types.indexOf('app_background')));
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    });

    sdkWidgets('no frames are counted without diagnostics consent',
        (tester) async {
      await setUpSdk(consent: kAnalyticsOnly);
      Pixelfree.screen('home');
      Pixelfree.debugPerformance!
          .addFrameDurations(const [Duration(milliseconds: 30)]);
      await Pixelfree.setConsent(both);
      Pixelfree.screen('cart');
      expect(await sent('frame_summary'), isEmpty);
    });

    sdkWidgets('cold startup is sent once, also when consent comes later',
        (tester) async {
      await setUpSdk(consent: kAnalyticsOnly);
      Pixelfree.screen('home');
      await tester.pump(); // first frame showing the first screen
      expect(Pixelfree.debugPerformance!.startupMs, isNotNull);
      expect(await sent('startup_summary'), isEmpty);

      await Pixelfree.setConsent(both);
      await Pixelfree.setConsent(
          const Consent(analytics: true, diagnostics: true, replay: true));
      Pixelfree.screen('cart');
      await tester.pump();
      final startups = await sent('startup_summary');
      expect(startups, hasLength(1));
      expect(startups.single['start_kind'], 'cold');
      expect(startups.single['duration_ms'], isA<int>());
    });

    sdkWidgets('autocaptureTaps: false disables singleton observers',
        (tester) async {
      _setView(tester);
      transport = FakeTransport();
      await Pixelfree.setup(testConfig(),
          transport: transport,
          storage: InMemoryStorage(),
          deviceInfo: kTestDevice,
          captureErrors: false,
          autocaptureTaps: false);
      await Pixelfree.setConsent(kAnalyticsOnly);
      Pixelfree.screen('home');
      await tester
          .pumpWidget(const PixelfreeTapObserver(child: SizedBox.expand()));
      await tester.tapAt(const Offset(10, 10));
      expect(await sent('tap'), isEmpty);
      expect(Pixelfree.autocaptureTaps, isFalse);
    });
  });
}
