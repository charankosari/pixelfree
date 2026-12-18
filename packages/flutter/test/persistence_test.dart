import 'package:pixelfree_analytics/pixelfree_core.dart';
import 'package:test/test.dart';

import 'support/fakes.dart';

void main() {
  group('queue persistence', () {
    test('corrupted stored queue is ignored; stored consent still applies',
        () async {
      final key = testConfig().projectKey;
      final storage = InMemoryStorage(<String, String>{
        'pixelfree.$key.queue': '{not json',
        'pixelfree.$key.consent':
            const Consent(analytics: true, diagnostics: false).encode(),
      });
      final h = Harness(storage: storage);
      await h.core.init();
      await h.core.flush();
      expect(
          h.transport.acceptedEvents.map((e) => e['type']), ['session_start']);
    });

    test('restored queue is capped to maxQueueSize, oldest dropped', () async {
      final storage = InMemoryStorage();
      final h1 = Harness(storage: storage);
      await h1.start(consent: const Consent(analytics: true));
      h1.transport.status = 503;
      for (var i = 0; i < 9; i++) {
        h1.core.track('e$i');
      }
      h1.core.onBackground();
      await h1.core.idle();
      h1.core.dispose();

      final h2 = Harness(storage: storage, config: testConfig(maxQueueSize: 3));
      await h2.core.init();
      await h2.core.flush();
      expect(h2.transport.acceptedEvents.map((e) => e['name'] ?? e['type']),
          ['e8', 'app_background', 'session_start']);
    });
  });
}
