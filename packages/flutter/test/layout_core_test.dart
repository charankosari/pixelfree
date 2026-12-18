import 'package:pixelfree_analytics/pixelfree_core.dart';
import 'package:test/test.dart';

import 'support/fakes.dart';

const Consent _replay = Consent(analytics: true, replay: true);

const List<LayoutNode> _nodes = <LayoutNode>[
  LayoutNode(id: 'hero', kind: 'image', x: 0.04, y: 0.1, w: 0.92, h: 0.3),
];

void _layout(AnalyticsCore core, [List<LayoutNode> nodes = _nodes]) =>
    core.layout(viewportWidth: 400, viewportHeight: 800, nodes: nodes);

List<Object?> _types(FakeTransport t) =>
    t.acceptedEvents.map((e) => e['type']).toList();

void main() {
  group('layout keyframes (core)', () {
    test('dedupe memory resets with a new session', () async {
      final h = Harness();
      await h.start(consent: _replay);
      h.core.screen('home');
      _layout(h.core);
      _layout(h.core); // deduped
      await h.core.reset(); // new session
      _layout(h.core); // same layout, new session => emitted
      await h.core.flush();
      expect(_types(h.transport), [
        'session_start',
        'screen_view',
        'layout_keyframe',
        'session_start',
        'screen_view',
        'layout_keyframe',
      ]);
    });

    test('rounding happens before dedupe', () async {
      final h = Harness();
      await h.start(consent: _replay);
      h.core.screen('home');
      _layout(h.core);
      _layout(h.core, const <LayoutNode>[
        LayoutNode(
            id: 'hero', kind: 'image', x: 0.040001, y: 0.1, w: 0.92, h: 0.3),
      ]);
      h.core
          .layout(viewportWidth: 400.04, viewportHeight: 799.96, nodes: _nodes);
      await h.core.flush();
      expect(
          _types(h.transport).where((t) => t == 'layout_keyframe').length, 1);
    });

    test('invalid keyframes are counted, not sent', () async {
      final h = Harness();
      await h.start(consent: _replay);
      h.core.screen('home');
      _layout(h.core, const <LayoutNode>[]);
      _layout(h.core, const <LayoutNode>[
        LayoutNode(id: 'ok', kind: 'button', x: double.nan, y: 0, w: 0, h: 0),
      ]);
      h.core.layout(viewportWidth: 0, viewportHeight: 800, nodes: _nodes);
      expect(h.core.droppedInvalid, 3);
      await h.core.flush();
      expect(_types(h.transport), ['session_start', 'screen_view']);
    });

    test('replay without analytics captures nothing', () async {
      final h = Harness();
      await h.start(consent: const Consent(replay: true));
      h.core.screen('home');
      _layout(h.core);
      await h.core.flush();
      expect(h.transport.accepted, isEmpty);
      expect(h.core.droppedInvalid, 0);
    });

    test('caller mutations after layout() do not leak into the queue',
        () async {
      final h = Harness();
      await h.start(consent: _replay);
      h.core.screen('home');
      final nodes = <LayoutNode>[..._nodes];
      _layout(h.core, nodes);
      nodes.clear();
      await h.core.flush();
      final kf = h.transport.acceptedEvents.last;
      expect((kf['nodes'] as List<dynamic>).length, 1);
      expect(kf['purpose'], 'replay');
      expect(kf['screen_id'], 'home');
    });

    test('persisted keyframes are dropped on restore when replay was revoked',
        () async {
      final storage = InMemoryStorage();
      final h1 = Harness(storage: storage);
      await h1.start(consent: _replay);
      h1.transport.status = 503; // keep everything queued
      h1.core.screen('home');
      _layout(h1.core);
      h1.core.onBackground(); // persists immediately
      await h1.core.idle();
      h1.core.dispose();

      // Simulate a consent store edited while the app was dead (e.g. revoked
      // from another code path that did not get to purge the queue).
      final key = testConfig().projectKey;
      expect(
          storage.values['pixelfree.$key.queue'], contains('layout_keyframe'));
      storage.values['pixelfree.$key.consent'] =
          const Consent(analytics: true).encode();

      final h2 = Harness(storage: storage);
      await h2.core.init();
      await h2.core.flush();
      expect(_types(h2.transport), isNot(contains('layout_keyframe')));
    });

    test('persisted keyframes survive a restart with replay consent', () async {
      final storage = InMemoryStorage();
      final h1 = Harness(storage: storage);
      await h1.start(consent: _replay);
      h1.transport.status = 503;
      h1.core.screen('home');
      _layout(h1.core);
      h1.core.onBackground();
      await h1.core.idle();
      h1.core.dispose();

      final h2 = Harness(storage: storage);
      await h2.core.init();
      await h2.core.flush();
      final kf = h2.transport.acceptedEvents
          .firstWhere((e) => e['type'] == 'layout_keyframe');
      expect(validateEvent(Map<String, Object?>.from(kf)), isNull);
      expect(kf['viewport'], {'w': 400, 'h': 800});
    });
  });
}
