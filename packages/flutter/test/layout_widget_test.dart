import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelfree_analytics/pixelfree_analytics.dart';

import 'support/fakes.dart';

const Consent _replay = Consent(analytics: true, replay: true);

/// Logical 400 x 800 view (physical 800 x 1600 @ 2x).
void _setView(WidgetTester tester) {
  tester.view.physicalSize = const Size(800, 1600);
  tester.view.devicePixelRatio = 2.0;
  addTearDown(tester.view.reset);
}

Future<Harness> _harness(Consent consent, {String screen = 'product'}) async {
  final h = Harness();
  await h.start(consent: consent);
  h.core.screen(screen);
  return h;
}

/// Lets the debounce timer fire, then runs the frame whose post-frame
/// callback performs the capture.
Future<void> _settleCapture(WidgetTester tester) async {
  await tester.pump(kLayoutCaptureDebounce);
  await tester.pump();
}

Future<List<Map<String, dynamic>>> _keyframes(Harness h) async {
  await h.core.flush();
  return h.transport.acceptedEvents
      .where((e) => e['type'] == 'layout_keyframe')
      .toList();
}

Widget _app(Widget child) =>
    Directionality(textDirection: TextDirection.ltr, child: child);

Widget _twoNodeScreen(AnalyticsCore core) => _app(PixelfreeLayoutScope(
      screenId: 'product',
      core: core,
      child: Stack(children: [
        Positioned(
          left: 40,
          top: 80,
          width: 368,
          height: 240,
          child: PixelfreeNode(
              id: 'hero', kind: 'image', child: const SizedBox.expand()),
        ),
        Positioned(
          left: 16,
          top: 640,
          width: 368,
          height: 48,
          child: PixelfreeNode(
              id: 'add_to_cart',
              kind: 'button',
              child: const SizedBox.expand()),
        ),
      ]),
    ));

void main() {
  testWidgets('scope with two nodes emits one normalized keyframe',
      (tester) async {
    _setView(tester);
    final h = await _harness(_replay);
    await tester.pumpWidget(_twoNodeScreen(h.core));
    await _settleCapture(tester);
    // Another frame with nothing changed must not add a keyframe.
    await tester.pump(const Duration(seconds: 1));

    final kfs = await _keyframes(h);
    expect(kfs, hasLength(1));
    final kf = kfs.single;
    expect(kf['purpose'], 'replay');
    expect(kf['screen_id'], 'product');
    expect(kf['viewport'], {'w': 400, 'h': 800});
    expect(kf['nodes'], [
      {'id': 'hero', 'kind': 'image', 'x': 0.1, 'y': 0.1, 'w': 0.92, 'h': 0.3},
      {
        'id': 'add_to_cart',
        'kind': 'button',
        'x': 0.04,
        'y': 0.8,
        'w': 0.92,
        'h': 0.06
      },
    ]);
    h.core.dispose();
  });

  testWidgets('nothing is captured without replay consent', (tester) async {
    _setView(tester);
    final h = await _harness(const Consent(analytics: true));
    await tester.pumpWidget(_twoNodeScreen(h.core));
    await _settleCapture(tester);
    expect(await _keyframes(h), isEmpty);
    expect(h.transport.acceptedEvents.map((e) => e['type']),
        ['session_start', 'screen_view']);
    h.core.dispose();
  });

  testWidgets('scope for another screen is not captured', (tester) async {
    _setView(tester);
    final h = await _harness(_replay, screen: 'home');
    await tester.pumpWidget(_twoNodeScreen(h.core)); // scope is 'product'
    await _settleCapture(tester);
    expect(await _keyframes(h), isEmpty);
    h.core.dispose();
  });

  testWidgets('AnalyticsTap inside a scope registers as a button node',
      (tester) async {
    _setView(tester);
    final h = await _harness(_replay);
    await tester.pumpWidget(_app(PixelfreeLayoutScope(
      screenId: 'product',
      core: h.core,
      child: Align(
        alignment: Alignment.topLeft,
        child: AnalyticsTap(
          targetId: 'buy',
          core: h.core,
          child: const SizedBox(width: 200, height: 80),
        ),
      ),
    )));
    await _settleCapture(tester);
    final kfs = await _keyframes(h);
    expect(kfs, hasLength(1));
    expect(kfs.single['nodes'], [
      {'id': 'buy', 'kind': 'button', 'x': 0, 'y': 0, 'w': 0.5, 'h': 0.1},
    ]);
    h.core.dispose();
  });

  testWidgets('scroll end inside AnalyticsScrollTracker recaptures',
      (tester) async {
    _setView(tester);
    final h = await _harness(_replay);
    await tester.pumpWidget(_app(PixelfreeLayoutScope(
      screenId: 'product',
      core: h.core,
      child: AnalyticsScrollTracker(
        targetId: 'feed',
        core: h.core,
        child: ListView(
          physics: const ClampingScrollPhysics(),
          children: [
            const SizedBox(height: 400),
            PixelfreeNode(
                id: 'card_1', kind: 'card', child: const SizedBox(height: 160)),
            const SizedBox(height: 2000),
          ],
        ),
      ),
    )));
    await _settleCapture(tester);

    await tester.drag(find.byType(ListView), const Offset(0, -200));
    await tester.pumpAndSettle();
    await _settleCapture(tester);

    final kfs = await _keyframes(h);
    expect(kfs, hasLength(2));
    final before = (kfs[0]['nodes'] as List<dynamic>).single as Map;
    final after = (kfs[1]['nodes'] as List<dynamic>).single as Map;
    expect(before['y'], 0.5); // 400 / 800
    expect(before['h'], 0.2); // 160 / 800
    expect(after['x'], before['x']);
    expect(after['h'], before['h']);
    // Moved up by the scrolled distance (normalized by the 800 px viewport).
    final moved = (before['y'] as num) - (after['y'] as num);
    expect(moved, greaterThan(0));
    final scroll = h.transport.acceptedEvents
        .firstWhere((e) => e['type'] == 'scroll_summary');
    expect(moved, closeTo((scroll['max_offset_y'] as num) / 800, 1e-4));
    h.core.dispose();
  });

  testWidgets('unmounting a node triggers a new keyframe without it',
      (tester) async {
    _setView(tester);
    final h = await _harness(_replay);
    Widget screen(bool showSecond) => _app(PixelfreeLayoutScope(
          screenId: 'product',
          core: h.core,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              PixelfreeNode(
                  id: 'a',
                  kind: 'text',
                  child: const SizedBox(width: 100, height: 80)),
              if (showSecond)
                PixelfreeNode(
                    id: 'b',
                    kind: 'image',
                    child: const SizedBox(width: 100, height: 80)),
            ],
          ),
        ));
    await tester.pumpWidget(screen(true));
    await _settleCapture(tester);
    await tester.pumpWidget(screen(false));
    await _settleCapture(tester);
    final kfs = await _keyframes(h);
    expect(kfs, hasLength(2));
    expect((kfs[0]['nodes'] as List).map((n) => n['id']), ['a', 'b']);
    expect((kfs[1]['nodes'] as List).map((n) => n['id']), ['a']);
    h.core.dispose();
  });

  testWidgets('zero-sized nodes are skipped', (tester) async {
    _setView(tester);
    final h = await _harness(_replay);
    await tester.pumpWidget(_app(PixelfreeLayoutScope(
      screenId: 'product',
      core: h.core,
      child: Column(children: [
        PixelfreeNode(
            id: 'empty', kind: 'other', child: const SizedBox.shrink()),
        PixelfreeNode(
            id: 'real',
            kind: 'text',
            child: const SizedBox(width: 8, height: 8)),
      ]),
    )));
    await _settleCapture(tester);
    final kfs = await _keyframes(h);
    expect((kfs.single['nodes'] as List).map((n) => n['id']), ['real']);
    h.core.dispose();
  });

  testWidgets('route change captures only the newly visible screen',
      (tester) async {
    _setView(tester);
    final h = Harness();
    await h.start(consent: _replay);
    Route<void> page(String name, double top) => PageRouteBuilder<void>(
          settings: RouteSettings(name: name),
          transitionDuration: const Duration(milliseconds: 500),
          pageBuilder: (_, __, ___) => PixelfreeLayoutScope(
            screenId: name,
            core: h.core,
            child: Stack(children: [
              Positioned(
                left: 0,
                top: top,
                width: 400,
                height: 80,
                child: PixelfreeNode(
                    id: '${name}_box',
                    kind: 'container',
                    child: const SizedBox.expand()),
              ),
            ]),
          ),
          transitionsBuilder: (_, a, __, child) =>
              FadeTransition(opacity: a, child: child),
        );
    final navKey = GlobalKey<NavigatorState>();
    await tester.pumpWidget(_app(Navigator(
      key: navKey,
      observers: [PixelfreeNavigatorObserver(core: h.core)],
      onGenerateRoute: (_) => page('home', 0),
    )));
    await tester.pumpAndSettle();
    await _settleCapture(tester);

    navKey.currentState!.push(page('detail', 400));
    // Debounce fires mid-transition (500 ms); capture must wait for it.
    await tester.pump();
    await tester.pumpAndSettle();
    await _settleCapture(tester);

    final kfs = await _keyframes(h);
    expect(kfs.map((k) => k['screen_id']), ['home', 'detail']);
    expect(kfs[1]['nodes'], [
      {
        'id': 'detail_box',
        'kind': 'container',
        'x': 0,
        'y': 0.5,
        'w': 1,
        'h': 0.1
      },
    ]);
    h.core.dispose();
  });
}
