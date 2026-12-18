// The smallest app that uses pixelfree_analytics. A full shop app is in
// examples/flutter-shop of the repository.
import 'package:flutter/material.dart';
import 'package:pixelfree_analytics/pixelfree_analytics.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Pixelfree.setup(const AnalyticsConfig(
    projectKey: 'pk_my_app',
    endpoint: 'http://10.0.2.2:4200', // @pixelfree/server on this computer, seen from the Android emulator
    appVersion: '1.0.0',
  ));
  runApp(MaterialApp(
    navigatorObservers: [PixelfreeNavigatorObserver()],
    initialRoute: 'home',
    routes: {'home': (_) => const Home()},
  ));
}

class Home extends StatelessWidget {
  const Home({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
        body: Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            // Nothing is collected until the user agrees.
            FilledButton(
              onPressed: () => Pixelfree.setConsent(const Consent(analytics: true)),
              child: const Text('Allow analytics'),
            ),
            TextButton(
              onPressed: () => Pixelfree.track('example_tapped'),
              child: const Text('Send an event'),
            ),
          ]),
        ),
      );
}
