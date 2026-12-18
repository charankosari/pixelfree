// Screen trees (protocol §4e): shared builder parity, and a real app that
// only calls setup() and adds the navigator observer.

import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pixelfree_analytics/pixelfree_analytics.dart';

import 'support/fakes.dart';

SourceNode _node(String k, double x, double y, double w, double h,
        [void Function(SourceNode n)? init]) =>
    SourceNode(k, x, y, w, h)..let(init);

extension on SourceNode {
  void let(void Function(SourceNode n)? f) => f?.call(this);
}

/// Same page as packages/js-core/test/tree.test.ts.
SourceNode _page({double scrolled = 300}) => _node('view', 0, 0, 400, 800, (n) {
      n.bg = '#ffffffff';
      n.children = [
        _node('scroll', 0, 50, 400, 700, (s) {
          s.scroll = ScrollInfo(400, 2000, 0, scrolled);
          s.children = [
            _node('button', 20, 1550 - scrolled, 360, 48, (b) {
              b
                ..id = 'buy'
                ..bg = '#ff0000ff'
                ..r = 99
                ..children = [
                  _node('text', 30, 1560 - scrolled, 100, 20, (t) {
                    t
                      ..fg = '#000000ff'
                      ..fs = 16;
                  }),
                ];
            }),
          ];
        }),
      ];
    });

/// A shop that knows nothing about analytics.
class _Shop extends StatelessWidget {
  const _Shop();
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('SECRET shop')),
        body: ListView.builder(
          itemCount: 50,
          itemExtent: 100,
          itemBuilder: (context, i) => Padding(
            padding: const EdgeInsets.all(8),
            child: GestureDetector(
              onTap: () => Navigator.pushNamed(context, 'product'),
              child: Container(
                decoration: BoxDecoration(
                  color: const Color(0xFFE3E8FF),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Row(children: [
                  const ColoredBox(
                      color: Colors.red,
                      child: SizedBox(width: 60, height: 60)),
                  Text('SECRET $i',
                      style: const TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.w700,
                          color: Color(0xFF1A2233))),
                ]),
              ),
            ),
          ),
        ),
      );
}

class _Product extends StatelessWidget {
  const _Product();
  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.white,
        body: SingleChildScrollView(
          child: Column(children: [
            for (var i = 0; i < 6; i++)
              const SizedBox(height: 200, child: Text('SECRET text')),
            const TextField(decoration: InputDecoration(hintText: 'SECRET')),
            const PixelfreePrivate(
                child: SizedBox(
                    width: 100, height: 40, child: Text('SECRET card'))),
            FilledButton(
              onPressed: () {},
              style: FilledButton.styleFrom(
                backgroundColor: const Color(0xFFD92D20),
                shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12)),
              ),
              child: const Text('SECRET buy'),
            ),
            Switch(value: true, onChanged: (_) {}),
            const Icon(Icons.favorite),
          ]),
        ),
      );
}

void main() {
  group('tree builder', () {
    test('FNV-1a matches the published vectors', () {
      expect(fnv1a32('foobar'), 'bf9cf968');
      expect(fnv1a64(''), 'cbf29ce484222325');
      expect(fnv1a64('foobar'), '85944171f73967e8');
    });

    test('same tree and hash as the JS and Kotlin cores', () {
      final t = buildTree(_page(), 400, 800);
      expect(validateTreeNodes(t.nodes), isNull);
      expect(t.nodes.map((n) => n['id']),
          ['a:4f0f1763', 'a:4c6d6c6e', 'buy', 'a:31ffe9d5']);
      expect(treeHash(t.viewport, t.nodes), 'f6dbcc6ca7a4f64a');
      final top = buildTree(_page(scrolled: 0), 400, 800);
      expect(treeHash(top.viewport, top.nodes), 'f6dbcc6ca7a4f64a');
    });
  });

  group('an app without any wrapping', () {
    late FakeTransport transport;
    final dispatcher = ui.PlatformDispatcher.instance;

    Future<void> start(WidgetTester tester, {Consent? consent}) async {
      tester.view.physicalSize = const Size(800, 1600);
      tester.view.devicePixelRatio = 2;
      addTearDown(tester.view.reset);
      tester.binding.shouldPropagateDevicePointerEvents = true;
      addTearDown(
          () => tester.binding.shouldPropagateDevicePointerEvents = false);
      transport = FakeTransport();
      await Pixelfree.setup(
        testConfig(sensitiveScreens: {'secret'}),
        transport: transport,
        storage: InMemoryStorage(),
        deviceInfo: kTestDevice,
        captureErrors: false,
      );
      await Pixelfree.setConsent(consent ??
          const Consent(analytics: true, diagnostics: false, replay: true));
      await tester.pumpWidget(MaterialApp(
        initialRoute: 'home',
        navigatorObservers: [PixelfreeNavigatorObserver()],
        routes: {
          '/': (_) => const _Shop(),
          'home': (_) => const _Shop(),
          'product': (_) => const _Product(),
        },
      ));
    }

    Future<List<Map<String, dynamic>>> sent(String type) async {
      await Pixelfree.flush();
      return transport.acceptedEvents.where((e) => e['type'] == type).toList();
    }

    Future<List<Map<String, dynamic>>> lastTree() async =>
        ((await sent('screen_tree')).last['nodes'] as List<dynamic>)
            .cast<Map<String, dynamic>>();

    // Through the engine, like a real finger.
    var pointer = 900;
    Duration now() =>
        Duration(milliseconds: DateTime.now().millisecondsSinceEpoch);
    var last = Offset.zero;
    void send(ui.PointerChange change, Offset p, int id) {
      final delta = change == ui.PointerChange.down ? Offset.zero : p - last;
      last = p;
      dispatcher.onPointerDataPacket!(ui.PointerDataPacket(data: [
        if (change == ui.PointerChange.down)
          ui.PointerData(
              viewId: dispatcher.implicitView!.viewId,
              device: id,
              pointerIdentifier: id,
              timeStamp: now(),
              change: ui.PointerChange.add,
              physicalX: p.dx * 2,
              physicalY: p.dy * 2),
        ui.PointerData(
            viewId: dispatcher.implicitView!.viewId,
            device: id,
            pointerIdentifier: id,
            timeStamp: now(),
            change: change,
            buttons: change == ui.PointerChange.up ? 0 : 1,
            physicalDeltaX: delta.dx * 2,
            physicalDeltaY: delta.dy * 2,
            physicalX: p.dx * 2,
            physicalY: p.dy * 2),
      ]));
    }

    Future<void> tap(WidgetTester tester, Offset p) async {
      final id = ++pointer;
      send(ui.PointerChange.down, p, id);
      await tester.pump(const Duration(milliseconds: 50));
      send(ui.PointerChange.up, p, id);
      await tester.pump();
    }

    Future<void> drag(WidgetTester tester, Offset from, Offset to) async {
      final id = ++pointer;
      send(ui.PointerChange.down, from, id);
      for (var i = 1; i <= 20; i++) {
        await tester.pump(const Duration(milliseconds: 30));
        send(ui.PointerChange.move, Offset.lerp(from, to, i / 20)!, id);
      }
      await tester.pump(const Duration(milliseconds: 300));
      send(ui.PointerChange.up, to, id);
      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
    }

    testWidgets('is redrawn with its real look, full length and taps',
        (tester) async {
      await start(tester);
      await tester.pump(const Duration(milliseconds: 1600));
      var t = await lastTree();
      final list = t.firstWhere((n) => n['k'] == 'list');
      expect(list['ch'], 5000);
      final cards = t.where((n) => n['bg'] == '#e3e8ffff').toList();
      expect(cards.length, inInclusiveRange(7, 11));
      expect(cards.first['r'], 14);
      final label = t.firstWhere((n) => n['k'] == 'text' && n['fs'] == 18);
      expect(label, containsPair('fg', '#1a2233ff'));
      expect(label, containsPair('fw', 700));
      expect(label, containsPair('ln', 1));
      expect(t.any((n) => n['bg'] == '#f44336ff'), isTrue); // ColoredBox

      // Scroll: rows seen before stay in the picture.
      await drag(tester, const Offset(200, 700), const Offset(200, 100));
      await drag(tester, const Offset(200, 700), const Offset(200, 100));
      t = await lastTree();
      final after = t.where((n) => n['bg'] == '#e3e8ffff').toList();
      expect(after.length, greaterThan(cards.length + 8));
      expect(after.take(cards.length).map((n) => n['id']),
          cards.map((n) => n['id']));
      final samples = (await sent('scroll_sample'))
          .expand((e) => e['samples'] as List<dynamic>)
          .map((s) => ((s as List<dynamic>)[1] as num).toDouble());
      expect(samples.reduce((a, b) => a > b ? a : b), greaterThan(1000));

      // Tap a row: recorded on the old screen even though it opens another.
      await tap(tester, const Offset(300, 400));
      final tapped = (await sent('tap')).single;
      expect(tapped['screen_id'], 'home');
      expect(t.map((n) => n['id']), contains(tapped['node']));
      final trees = (await sent('screen_tree')).map((e) => e['tree_hash']);
      expect(trees, contains(tapped['tree_hash']));

      for (var i = 0; i < 25; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      final p = await lastTree();
      expect((await sent('screen_tree')).last['screen_id'], 'product');
      expect(p.any((n) => n['bg'] == '#e3e8ffff'), isFalse,
          reason: 'the covered screen is left out');
      final page = p.firstWhere((n) => n['k'] == 'scroll');
      expect(page['ch'], greaterThan(1200));
      expect(p.where((n) => n['k'] == 'input' && n['m'] == true), hasLength(1));
      expect(p.where((n) => n['k'] == 'other' && n['m'] == true), hasLength(1));
      expect(p.where((n) => n['k'] == 'switch'), hasLength(1));
      expect(p.where((n) => n['k'] == 'icon'), isNotEmpty);
      final buy = p.firstWhere((n) => n['bg'] == '#d92d20ff');
      expect(buy['r'], 12);

      expect(jsonEncode(transport.accepted), isNot(contains('SECRET')));
      await tester.pumpWidget(const SizedBox());
      await Pixelfree.shutdown();
    });

    testWidgets('a tap observer or AnalyticsTap never counts twice',
        (tester) async {
      await start(tester);
      await tester.pumpWidget(Directionality(
        textDirection: TextDirection.ltr,
        child: PixelfreeTapObserver(
          child: Column(children: [
            AnalyticsTap(
                targetId: 'cta',
                child: Container(height: 300, color: Colors.red)),
            Container(height: 300, color: Colors.blue),
          ]),
        ),
      ));
      await tap(tester, const Offset(100, 100));
      await tap(tester, const Offset(100, 400));
      final taps = await sent('tap');
      expect(taps.map((e) => e['target_id']), ['cta', 'auto:c2r8']);
      expect(taps.every((e) => e['node'] != null), isTrue);
      await tester.pumpWidget(const SizedBox());
      await Pixelfree.shutdown();
    });

    testWidgets(
        'nothing is read without replay consent or on sensitive screens',
        (tester) async {
      await start(tester, consent: kAnalyticsOnly);
      await tester.pump(const Duration(seconds: 4));
      await tap(tester, const Offset(300, 400));
      await Pixelfree.setConsent(
          const Consent(analytics: true, diagnostics: false, replay: true));
      Pixelfree.screen('secret');
      await tester.pump(const Duration(seconds: 4));
      expect(await sent('screen_tree'), isEmpty);
      final tapped = (await sent('tap')).single;
      expect(tapped.containsKey('x'), isFalse);
      expect(tapped.containsKey('node'), isFalse);
      await tester.pumpWidget(const SizedBox());
      await Pixelfree.shutdown();
    });
  });
}
