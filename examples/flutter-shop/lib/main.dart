// Flutter twin of examples/expo-shop: same screens, labels and analytics ids, so the
// testbed (testbed/run.mjs) can drive all three example apps with one bot.
//
// First run (like a regular app after install):
//   welcome → privacy (pixelfree consent) → notifications (system permission dialog) → sign_up
// then: home → product → cart → checkout → payment (sensitive) → order_confirmed
import 'package:flutter/material.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:pixelfree_analytics/pixelfree_analytics.dart';
import 'package:shared_preferences/shared_preferences.dart';

// Android emulator reaches the host via 10.0.2.2. Override at build time:
//   flutter run --dart-define=PIXELFREE_ENDPOINT=http://10.0.2.2:8091
const endpoint = String.fromEnvironment('PIXELFREE_ENDPOINT', defaultValue: 'http://10.0.2.2:8090');

Future<void> main() async {
  final appStart = DateTime.now();
  WidgetsFlutterBinding.ensureInitialized();
  await Pixelfree.setup(
    const AnalyticsConfig(
      projectKey: 'pk_demo_local',
      endpoint: endpoint,
      appVersion: '1.0.0',
      appBuild: '1',
      sensitiveScreens: {'payment'},
      flushAt: 10,
      flushIntervalMs: 5000,
      debug: true,
    ),
    appStart: appStart,
  );
  consent.value = Pixelfree.core?.consent ?? Consent.none;
  prefs = await SharedPreferences.getInstance();
  runApp(ShopApp(onboarded: prefs.getBool('onboarded') ?? false));
}

late final SharedPreferences prefs;

/// The app's view of the user's choice (the SDK persists it).
final consent = ValueNotifier<Consent>(Consent.none);

Future<void> decide(Consent c) async {
  await Pixelfree.setConsent(c);
  consent.value = c;
}

const _titles = {
  'welcome': 'Pixelfree Shop',
  'privacy': 'Privacy',
  'notifications': 'Notifications',
  'sign_up': 'Account',
  'home': 'Pixelfree Shop',
  'product': 'Product',
  'cart': 'Cart',
  'checkout': 'Checkout',
  'payment': 'Payment (sensitive)',
  'order_confirmed': 'Done',
};

class ShopApp extends StatelessWidget {
  const ShopApp({super.key, required this.onboarded});
  final bool onboarded;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Pixelfree Shop',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorSchemeSeed: const Color(0xFF2F5FD0), useMaterial3: true),
      navigatorObservers: [PixelfreeNavigatorObserver()],
      initialRoute: onboarded ? 'home' : 'welcome',
      onGenerateRoute: (settings) {
        final page = switch (settings.name) {
          'welcome' => const WelcomePage(),
          'privacy' => const PrivacyPage(),
          'notifications' => const NotificationsPage(),
          'sign_up' => const SignUpPage(),
          'home' => const HomePage(),
          'product' => const ProductPage(),
          'cart' => const CartPage(),
          'checkout' => const CheckoutPage(),
          'payment' => const PaymentPage(),
          'order_confirmed' => const ConfirmedPage(),
          _ => null,
        };
        if (page == null) return null;
        return MaterialPageRoute<void>(
          settings: settings,
          builder: (_) => Scaffold(
            appBar: AppBar(
              title: Text(_titles[settings.name]!),
              automaticallyImplyLeading: !const {'order_confirmed', 'welcome'}.contains(settings.name),
            ),
            body: page,
          ),
        );
      },
      // Auto-captured taps app-wide + consent UI drawn over every screen.
      builder: (context, child) => PixelfreeTapObserver(
        child: Stack(children: [
          Positioned.fill(
            child: Column(children: [Expanded(child: child!), const ConsentBar()]),
          ),
          const ReplayIndicator(),
        ]),
      ),
    );
  }
}

/// Footer once the user opted in (the choice itself is made during onboarding).
class ConsentBar extends StatelessWidget {
  const ConsentBar({super.key});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<Consent>(
      valueListenable: consent,
      builder: (context, c, _) {
        if (!(c.analytics || c.diagnostics)) return const SizedBox.shrink();
        return Material(
          color: const Color(0xFFF3F4F6),
          child: SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
              child: Row(children: [
                Expanded(
                  child: Text(
                    'analytics ${_on(c.analytics)} · diagnostics ${_on(c.diagnostics)} · replay ${_on(c.replay)}',
                    style: const TextStyle(fontSize: 12, color: Color(0xFF374151)),
                  ),
                ),
                AnalyticsTap(
                  targetId: 'consent_revoke',
                  child: TextButton(onPressed: () => decide(Consent.none), child: const Text('Turn off')),
                ),
              ]),
            ),
          ),
        );
      },
    );
  }
}

String _on(bool b) => b ? 'on' : 'off';

/// Visible indicator while replay data is collected (Apple guideline 2.5.14).
class ReplayIndicator extends StatelessWidget {
  const ReplayIndicator({super.key});

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<Consent>(
        valueListenable: consent,
        builder: (context, c, _) => !(c.analytics && c.replay)
            ? const SizedBox.shrink()
            : Positioned(
                top: MediaQuery.paddingOf(context).top + 64,
                right: 12,
                child: IgnorePointer(
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    decoration: BoxDecoration(color: const Color(0xFFE0569B), borderRadius: BorderRadius.circular(99)),
                    child: const Text('● Replay on',
                        style: TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700)),
                  ),
                ),
              ),
      );
}

// ---- building blocks --------------------------------------------------------------------

Widget button(BuildContext context, String id, String label, VoidCallback onPressed, {bool subtle = false}) =>
    AnalyticsTap(
      targetId: id,
      child: SizedBox(
        width: double.infinity,
        child: subtle
            ? OutlinedButton(onPressed: onPressed, child: Text(label))
            : FilledButton(onPressed: onPressed, child: Text(label)),
      ),
    );

/// A grey block that shows up in wireframe replay as [kind] (never its content).
Widget block(String id, String kind, {double h = 80}) => PixelfreeNode(
      id: id,
      kind: kind,
      child: Container(
        height: h,
        decoration: BoxDecoration(color: const Color(0xFFE5E7EB), borderRadius: BorderRadius.circular(8)),
      ),
    );

Widget title(String id, String text) => PixelfreeNode(
      id: id,
      kind: 'text',
      child: Text(text, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
    );

Widget page(List<Widget> children) => ListView(
      padding: const EdgeInsets.all(16),
      children: [for (final c in children) Padding(padding: const EdgeInsets.only(bottom: 12), child: c)],
    );

// ---- onboarding (first run) -----------------------------------------------------------------

class WelcomePage extends StatelessWidget {
  const WelcomePage({super.key});

  @override
  Widget build(BuildContext context) => PixelfreeLayoutScope(
        screenId: 'welcome',
        child: page([
          title('welcome_title', 'Welcome to Pixelfree Shop'),
          const Text("Everyday products, delivered fast. Let's get you set up — it takes 30 seconds.",
              style: TextStyle(color: Color(0xFF6B7280))),
          block('welcome_art', 'image', h: 220),
          button(context, 'get_started', 'Get started', () => Navigator.pushNamed(context, 'privacy')),
        ]),
      );
}

/// The pixelfree consent choice, as an onboarding step.
class PrivacyPage extends StatelessWidget {
  const PrivacyPage({super.key});

  @override
  Widget build(BuildContext context) {
    Future<void> next(Consent c) async {
      await decide(c);
      if (context.mounted) Navigator.pushNamed(context, 'notifications');
    }

    return PixelfreeLayoutScope(
      screenId: 'privacy',
      child: page([
        title('privacy_title', 'Your privacy'),
        const Text(
          'Help us improve the app? We record which screens you visit and what you tap — never your screen, '
          'audio or what you type. Replay additionally records where you tap, to draw a wireframe of your visit.',
          style: TextStyle(color: Color(0xFF6B7280)),
        ),
        button(context, 'consent_all', 'Allow replay',
            () => next(const Consent(analytics: true, diagnostics: true, replay: true))),
        button(context, 'consent_analytics', 'Analytics only',
            () => next(const Consent(analytics: true, diagnostics: true)), subtle: true),
        button(context, 'consent_decline', 'No thanks', () => next(Consent.none), subtle: true),
      ]),
    );
  }
}

/// Asks for the Android 13+ runtime notification permission (system dialog).
class NotificationsPage extends StatelessWidget {
  const NotificationsPage({super.key});

  @override
  Widget build(BuildContext context) {
    void next(bool granted) {
      Pixelfree.track('notifications_permission', {'granted': granted});
      Navigator.pushNamed(context, 'sign_up');
    }

    return PixelfreeLayoutScope(
      screenId: 'notifications',
      child: page([
        title('notifications_title', 'Get order updates'),
        const Text("We'll let you know when your order ships and arrives. No marketing spam.",
            style: TextStyle(color: Color(0xFF6B7280))),
        button(context, 'allow_notifications', 'Allow notifications', () async {
          final status = await Permission.notification.request();
          if (context.mounted) next(status.isGranted);
        }),
        button(context, 'notifications_later', 'Not now', () => next(false), subtle: true),
      ]),
    );
  }
}

class SignUpPage extends StatelessWidget {
  const SignUpPage({super.key});

  @override
  Widget build(BuildContext context) {
    Future<void> finish() async {
      await prefs.setBool('onboarded', true);
      if (context.mounted) Navigator.pushNamedAndRemoveUntil(context, 'home', (_) => false);
    }

    return PixelfreeLayoutScope(
      screenId: 'sign_up',
      child: page([
        title('sign_up_title', 'Create your account'),
        // Real inputs: the testbed types canary values here and checks they never leave the device.
        const TextField(
            keyboardType: TextInputType.name,
            decoration: InputDecoration(hintText: 'Full name', border: OutlineInputBorder())),
        const TextField(
            keyboardType: TextInputType.emailAddress,
            autocorrect: false,
            decoration: InputDecoration(hintText: 'Email', border: OutlineInputBorder())),
        button(context, 'create_account', 'Create account', () {
          Pixelfree.track('sign_up_completed', {'method': 'email'});
          finish();
        }),
        button(context, 'skip_sign_up', 'Skip for now', finish, subtle: true),
      ]),
    );
  }
}

// ---- screens --------------------------------------------------------------------------------

class HomePage extends StatelessWidget {
  const HomePage({super.key});

  @override
  Widget build(BuildContext context) => PixelfreeLayoutScope(
        screenId: 'home',
        child: AnalyticsScrollTracker(
          targetId: 'home_feed',
          child: page([
            title('featured_title', 'Featured'),
            for (var i = 1; i <= 6; i++)
              AnalyticsTap(
                targetId: 'product_card_$i',
                child: Card(
                  margin: EdgeInsets.zero,
                  child: InkWell(
                    onTap: () => Navigator.pushNamed(context, 'product'),
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Container(height: 120, color: const Color(0xFFE5E7EB)),
                        const SizedBox(height: 8),
                        Text('Product $i', style: const TextStyle(fontWeight: FontWeight.w600)),
                      ]),
                    ),
                  ),
                ),
              ),
          ]),
        ),
      );
}

class ProductPage extends StatelessWidget {
  const ProductPage({super.key});

  @override
  Widget build(BuildContext context) => PixelfreeLayoutScope(
        screenId: 'product',
        child: AnalyticsScrollTracker(
          targetId: 'product_scroll',
          child: page([
            block('product_image', 'image', h: 260),
            title('product_title', 'Product'),
            block('product_description', 'text', h: 60),
            block('product_reviews', 'list', h: 60),
            // Deliberately does nothing: auto-capture records "wishlist" and the server flags
            // dead taps / rage taps on it.
            PixelfreeNode(
              id: 'wishlist',
              kind: 'button',
              child: SizedBox(
                width: double.infinity,
                child: OutlinedButton(onPressed: () {}, child: const Text('♡ Save for later')),
              ),
            ),
            button(context, 'add_to_cart', 'Add to cart', () {
              Pixelfree.track('add_to_cart', {'item_count': 1, 'currency': 'INR'});
              Navigator.pushNamed(context, 'cart');
            }),
          ]),
        ),
      );
}

class CartPage extends StatelessWidget {
  const CartPage({super.key});

  @override
  Widget build(BuildContext context) => PixelfreeLayoutScope(
        screenId: 'cart',
        child: page([
          title('cart_title', 'Your cart'),
          block('cart_item', 'card'),
          button(context, 'checkout', 'Checkout', () => Navigator.pushNamed(context, 'checkout')),
        ]),
      );
}

class CheckoutPage extends StatelessWidget {
  const CheckoutPage({super.key});

  @override
  Widget build(BuildContext context) => PixelfreeLayoutScope(
        screenId: 'checkout',
        child: page([
          title('checkout_title', 'Checkout'),
          block('order_summary', 'card'),
          button(context, 'go_to_payment', 'Continue to payment', () => Navigator.pushNamed(context, 'payment')),
          button(context, 'simulate_error', 'Simulate handled error', () {
            try {
              throw StateError('demo — message is never sent');
            } catch (e) {
              Pixelfree.captureError(e.runtimeType.toString(), handled: true);
            }
          }, subtle: true),
        ]),
      );
}

/// Sensitive: the SDK never captures layout or taps here, even with a scope.
class PaymentPage extends StatelessWidget {
  const PaymentPage({super.key});

  @override
  Widget build(BuildContext context) => PixelfreeLayoutScope(
        screenId: 'payment',
        child: page([
          const Text('Payment', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
          const Text('Sensitive screen: taps and layout here are never recorded.',
              style: TextStyle(color: Color(0xFF6B7280))),
          // Real inputs: the testbed types canary values here and checks they never leave the device.
          for (final (hint, type) in [
            ('Card number', TextInputType.number),
            ('Email', TextInputType.emailAddress),
            ('Name on card', TextInputType.name),
          ])
            TextField(
              keyboardType: type,
              autocorrect: false,
              decoration: InputDecoration(hintText: hint, border: const OutlineInputBorder()),
            ),
          button(context, 'pay_now', 'Pay now', () {
            Pixelfree.track('purchase_completed', {'item_count': 1, 'currency': 'INR'});
            Navigator.pushNamedAndRemoveUntil(context, 'order_confirmed', ModalRoute.withName('home'));
          }),
        ]),
      );
}

class ConfirmedPage extends StatelessWidget {
  const ConfirmedPage({super.key});

  @override
  Widget build(BuildContext context) => PixelfreeLayoutScope(
        screenId: 'order_confirmed',
        child: page([
          title('confirmed_title', 'Order confirmed'),
          button(context, 'back_home', 'Back to shop', () => Navigator.popUntil(context, ModalRoute.withName('home'))),
        ]),
      );
}
