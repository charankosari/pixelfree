// Route templating / host allowlist (protocol §4d) and the core's
// request/startup/frames consent rules. Pure Dart (package:test).

import 'package:pixelfree_analytics/pixelfree_core.dart';
import 'package:test/test.dart';

import 'support/fakes.dart';

void main() {
  group('templateRoute', () {
    const cases = <String, String>{
      // Conformance URLs.
      'https://api.shop.com': '/',
      'https://api.shop.com/v2/users/12345/orders?token=abc&email=a@b.c':
          '/v2/users/:id/orders',
      'https://API.Shop.com:8443/a/deadbeef12/b/cafe/decade':
          '/a/:id/b/cafe/decade',
      'https://user:pw@api.shop.com/v1/items#frag': '/v1/items',
      'https://api.shop.com/product/550e8400-e29b-41d4-a716-446655440000/reviews':
          '/product/:id/reviews',
      'https://api.shop.com/search/hello%20world': '/search/:id',
      'https://api.shop.com/u/john@x.com/a=b/x+y/c:d': '/u/:id/:id/:id/:id',
      'https://api.shop.com/1/2/3/4/5/6/7/8/9/10':
          '/:id/:id/:id/:id/:id/:id/:id/:id/:rest',
      'https://api.shop.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ok': '/:id/ok',
      'https://img.cdn.shop.com/p/9.jpg': '/p/9.jpg',
      // More edge cases.
      'https://api.shop.com/': '/',
      'https://api.shop.com?q=1': '/',
      'https://api.shop.com#top': '/',
      'https://api.shop.com//v1///items/': '/v1/items',
      'https://api.shop.com/v1/ABCDEF12': '/v1/:id',
      'https://api.shop.com/v1/abcdef1': '/v1/abcdef1', // 7 hex chars: kept
      'https://api.shop.com/v1/deadbeef': '/v1/:id', // exactly 8 hex
      'https://api.shop.com/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz': // 32 chars
          '/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
      'https://api.shop.com/data/file.v2_final-1.json':
          '/data/file.v2_final-1.json',
      'https://api.shop.com/a/b/c/d/e/f/g/h': '/a/b/c/d/e/f/g/h', // 8: no rest
      'https://api.shop.com/a/b/c/d/e/f/g/h/i': '/a/b/c/d/e/f/g/h/:rest',
      '//cdn.shop.com/img/1': '/img/:id', // protocol-relative
      '/v1/items/42?x=1': '/v1/items/:id', // relative path
      'v1/items#x': '/v1/items',
      '': '/',
      'https://api.shop.com/café': '/:id', // non-ASCII
    };
    cases.forEach((url, route) {
      test(url.isEmpty ? '(empty)' : url, () {
        expect(templateRoute(url), route);
      });
    });

    test('long routes are cut to <= 128 chars and end with :rest', () {
      final seg = 'g' * 32; // not hex, <= 32 chars: kept
      final url = 'https://api.shop.com/${List.filled(8, seg).join('/')}';
      final route = templateRoute(url);
      expect(route, '/$seg/$seg/$seg/:rest');
      expect(route.length, lessThanOrEqualTo(128));
    });

    test('every templated route matches the schema pattern', () {
      final re = RegExp(r'^/[A-Za-z0-9_.:/-]{0,127}$');
      for (final url in cases.keys) {
        expect(re.hasMatch(templateRoute(url)), isTrue, reason: url);
      }
    });
  });

  group('hostOf', () {
    test('lower-cases and strips credentials and port', () {
      expect(hostOf('https://user:pw@API.Shop.com:8443/x'), 'api.shop.com');
      expect(hostOf('http://localhost:8080'), 'localhost');
      expect(hostOf('//cdn.shop.com/a'), 'cdn.shop.com');
    });
    test('null for relative URLs, IPv6 literals and odd hosts', () {
      expect(hostOf('/v1/items'), isNull);
      expect(hostOf('not a url'), isNull);
      expect(hostOf('https://[::1]:8080/x'), isNull);
      expect(hostOf('https://bad_host.com/x'), isNull);
      expect(hostOf('https:///nohost'), isNull);
    });
  });

  group('hostAllowed', () {
    const allow = <String>['api.shop.com', '*.cdn.shop.com'];
    test('exact match', () {
      expect(hostAllowed('api.shop.com', allow), isTrue);
      expect(hostAllowed('api.shop.com.evil.com', allow), isFalse);
      expect(hostAllowed('shop.com', allow), isFalse);
    });
    test('wildcard matches subdomains only, not the apex', () {
      expect(hostAllowed('img.cdn.shop.com', allow), isTrue);
      expect(hostAllowed('a.b.cdn.shop.com', allow), isTrue);
      expect(hostAllowed('cdn.shop.com', allow), isFalse);
      expect(hostAllowed('evilcdn.shop.com', allow), isFalse);
    });
    test('rules are case-insensitive', () {
      expect(hostAllowed('api.shop.com', const ['API.Shop.COM']), isTrue);
    });
  });

  test('normalizeMethod', () {
    expect(normalizeMethod('get'), 'GET');
    expect(normalizeMethod('Patch'), 'PATCH');
    expect(normalizeMethod('TRACE'), 'OTHER');
    expect(normalizeMethod(''), 'OTHER');
  });

  group('core', () {
    Future<Harness> start(Consent c) async {
      final h = Harness(config: testConfig(networkHosts: ['api.shop.com']));
      await h.start(consent: c);
      return h;
    }

    Future<List<Map<String, dynamic>>> sent(Harness h, String type) async {
      await h.core.flush();
      return h.transport.acceptedEvents
          .where((e) => e['type'] == type)
          .toList();
    }

    test('wantsRequest needs diagnostics consent and an allowlisted host',
        () async {
      final h = await start(kAnalyticsOnly);
      expect(h.core.wantsRequest('https://api.shop.com/x'), isFalse);
      await h.core.setConsent(const Consent(diagnostics: true));
      expect(h.core.wantsRequest('https://api.shop.com/x'), isTrue);
      expect(h.core.wantsRequest('https://other.com/x'), isFalse);
      expect(h.core.wantsRequest('/relative'), isFalse);
    });

    test('no networkHosts => nothing recorded', () async {
      final h = Harness();
      await h.start(consent: const Consent(analytics: true, diagnostics: true));
      h.core.request('GET', 'https://api.shop.com/x', 200, 5);
      expect(await sent(h, 'request_summary'), isEmpty);
    });

    test('startup needs diagnostics; frames need diagnostics + screen',
        () async {
      final h = await start(kAnalyticsOnly);
      h.core.screen('home');
      h.core.startup(100, 'cold');
      h.core.frames(10, 1, 0, 500);
      await h.core.setConsent(const Consent(diagnostics: true));
      h.core.frames(10, 1, 0, 500); // no analytics => no screen => skipped
      h.core.startup(120.4, 'cold');
      final startups = await sent(h, 'startup_summary');
      expect(startups, hasLength(1));
      expect(startups.single['duration_ms'], 120);
      expect(startups.single.containsKey('screen_id'), isFalse);
      expect(await sent(h, 'frame_summary'), isEmpty);
      expect(h.core.droppedInvalid, 0);
    });

    test('negative durations clamp to 0, status 0 is a network error',
        () async {
      final h = await start(const Consent(diagnostics: true));
      h.core.request('get', 'https://api.shop.com/v1/x', 0, -3);
      final events = await sent(h, 'request_summary');
      expect(events.single['duration_ms'], 0);
      expect(events.single['status_class'], 0);
      expect(events.single['method'], 'GET');
    });
  });
}
