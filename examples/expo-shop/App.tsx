import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  AnalyticsProvider,
  LayoutScope,
  TrackedPressable,
  TrackedView,
  type LayoutKind,
  useAnalytics,
  useConsent,
  useNavigationTracking,
  useScrollTracking,
} from '@pixelfree/react-native';
import { StatusBar } from 'expo-status-bar';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

// Android emulator reaches the host machine via 10.0.2.2. Override with EXPO_PUBLIC_PIXELFREE_ENDPOINT.
const ENDPOINT =
  process.env.EXPO_PUBLIC_PIXELFREE_ENDPOINT ?? (Platform.OS === 'android' ? 'http://10.0.2.2:8090' : 'http://localhost:8090');

type Routes = {
  home: undefined;
  product: undefined;
  cart: undefined;
  checkout: undefined;
  payment: undefined;
  order_confirmed: undefined;
};
const Stack = createNativeStackNavigator<Routes>();
type Props<R extends keyof Routes> = NativeStackScreenProps<Routes, R>;

export default function App() {
  return (
    <SafeAreaProvider>
      <AnalyticsProvider
        config={{
          projectKey: 'pk_demo_local',
          endpoint: ENDPOINT,
          appVersion: '1.0.0',
          appBuild: '1',
          sensitiveScreens: ['payment'],
          flushAt: 10,
          flushIntervalMs: 5000,
          debug: true,
        }}
      >
        <Root />
      </AnalyticsProvider>
    </SafeAreaProvider>
  );
}

function Root() {
  const navigationRef = useNavigationContainerRef<Routes>();
  const tracking = useNavigationTracking(navigationRef);
  return (
    <NavigationContainer ref={navigationRef} {...tracking}>
      <StatusBar style="auto" />
      <Stack.Navigator>
        <Stack.Screen name="home" component={Home} options={{ title: 'Pixelfree Shop' }} />
        <Stack.Screen name="product" component={Product} options={{ title: 'Product' }} />
        <Stack.Screen name="cart" component={Cart} options={{ title: 'Cart' }} />
        <Stack.Screen name="checkout" component={Checkout} options={{ title: 'Checkout' }} />
        <Stack.Screen name="payment" component={Payment} options={{ title: 'Payment (sensitive)' }} />
        <Stack.Screen name="order_confirmed" component={Confirmed} options={{ title: 'Done', headerBackVisible: false }} />
      </Stack.Navigator>
      <ConsentBanner />
      {/* Rendered after the navigator: native screens would otherwise cover it on Android. */}
      <ReplayIndicator />
    </NavigationContainer>
  );
}

/** Consent UI: nothing is collected until the user chooses. */
function ConsentBanner() {
  const [consent, setConsent] = useConsent();
  const decided = consent.analytics || consent.diagnostics;
  if (decided) {
    return (
      <SafeAreaView edges={['bottom']} style={styles.footer}>
        <Text style={styles.footerText}>
          analytics {on(consent.analytics)} · diagnostics {on(consent.diagnostics)} · replay {on(consent.replay)}
        </Text>
        <TrackedPressable analyticsId="consent_revoke" style={styles.link} onPress={() => setConsent({ analytics: false, diagnostics: false, replay: false })}>
          <Text style={styles.linkText}>Turn off</Text>
        </TrackedPressable>
      </SafeAreaView>
    );
  }
  return (
    <SafeAreaView edges={['bottom']} style={styles.banner}>
      <Text style={styles.bannerTitle}>Help us improve the app?</Text>
      <Text style={styles.bannerBody}>
        We record which screens you visit and what you tap — never your screen, audio or what you type.
        Replay additionally records where you tap, to draw a wireframe of your visit.
      </Text>
      <View style={styles.row}>
        <Button id="consent_decline" label="No thanks" onPress={() => setConsent({ analytics: false, diagnostics: false, replay: false })} subtle />
        <Button id="consent_analytics" label="Analytics only" onPress={() => setConsent({ analytics: true, diagnostics: true, replay: false })} subtle />
        <Button id="consent_all" label="Allow replay" onPress={() => setConsent({ analytics: true, diagnostics: true, replay: true })} />
      </View>
    </SafeAreaView>
  );
}

/** Visible indicator while replay data is collected (Apple guideline 2.5.14). */
function ReplayIndicator() {
  const [consent] = useConsent();
  if (!(consent.analytics && consent.replay)) return null;
  return (
    <View style={styles.indicator} pointerEvents="none">
      <Text style={styles.indicatorText}>● Replay on</Text>
    </View>
  );
}

const on = (b: boolean) => (b ? 'on' : 'off');

function Button({ id, label, onPress, subtle }: { id: string; label: string; onPress: () => void; subtle?: boolean }) {
  return (
    <TrackedPressable analyticsId={id} onPress={onPress} style={({ pressed }) => [styles.button, subtle && styles.buttonSubtle, pressed && { opacity: 0.6 }]}>
      <Text style={[styles.buttonText, subtle && styles.buttonTextSubtle]}>{label}</Text>
    </TrackedPressable>
  );
}

/** A grey block that shows up in wireframe replay as `kind` (never its content). */
function Block({ id, kind = 'container', h = 80 }: { id: string; kind?: LayoutKind; h?: number }) {
  return <TrackedView analyticsId={id} kind={kind} style={[styles.placeholder, { height: h }]} />;
}

function Title({ id, children }: { id: string; children: string }) {
  return (
    <TrackedView analyticsId={id} kind="text">
      <Text style={styles.h1}>{children}</Text>
    </TrackedView>
  );
}

function Home({ navigation }: Props<'home'>) {
  const scroll = useScrollTracking('home_feed');
  return (
    <LayoutScope screenId="home">
      <ScrollView {...scroll} contentContainerStyle={styles.page}>
        <Title id="featured_title">Featured</Title>
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <TrackedPressable key={i} analyticsId={`product_card_${i}`} onPress={() => navigation.navigate('product')} style={styles.card}>
            <View style={[styles.placeholder, { height: 120 }]} />
            <Text style={styles.cardText}>Product {i}</Text>
          </TrackedPressable>
        ))}
      </ScrollView>
    </LayoutScope>
  );
}

function Product({ navigation }: Props<'product'>) {
  const analytics = useAnalytics();
  const scroll = useScrollTracking('product_scroll');
  return (
    <LayoutScope screenId="product">
      <ScrollView {...scroll} contentContainerStyle={styles.page}>
        <Block id="product_image" kind="image" h={260} />
        <Title id="product_title">Product</Title>
        <Block id="product_description" kind="text" h={60} />
        <Block id="product_reviews" kind="list" h={60} />
        {/* Deliberately NOT a TrackedPressable and does nothing: auto-capture still records
            the tap as "wishlist" (registered box), and the server flags it as a dead tap. */}
        <TrackedView analyticsId="wishlist" kind="button">
          <Pressable onPress={() => undefined} style={[styles.button, styles.buttonSubtle]}>
            <Text style={[styles.buttonText, styles.buttonTextSubtle]}>♡ Save for later</Text>
          </Pressable>
        </TrackedView>
        <Button
          id="add_to_cart"
          label="Add to cart"
          onPress={() => {
            analytics.track('add_to_cart', { item_count: 1, currency: 'INR' });
            navigation.navigate('cart');
          }}
        />
      </ScrollView>
    </LayoutScope>
  );
}

function Cart({ navigation }: Props<'cart'>) {
  return (
    <LayoutScope screenId="cart">
      <View style={styles.page}>
        <Title id="cart_title">Your cart</Title>
        <Block id="cart_item" kind="card" />
        <Button id="checkout" label="Checkout" onPress={() => navigation.navigate('checkout')} />
      </View>
    </LayoutScope>
  );
}

function Checkout({ navigation }: Props<'checkout'>) {
  const analytics = useAnalytics();
  return (
    <LayoutScope screenId="checkout">
      <View style={styles.page}>
        <Title id="checkout_title">Checkout</Title>
        <Block id="order_summary" kind="card" />
        <Button id="go_to_payment" label="Continue to payment" onPress={() => navigation.navigate('payment')} />
        <Button
          id="simulate_error"
          label="Simulate handled error"
          subtle
          onPress={() => analytics.captureError(new TypeError('demo — message is never sent'), true)}
        />
      </View>
    </LayoutScope>
  );
}

/** Sensitive: the SDK never captures layout or taps here, even with a scope. */
function Payment({ navigation }: Props<'payment'>) {
  const analytics = useAnalytics();
  return (
    <LayoutScope screenId="payment">
      <View style={styles.page}>
        <Text style={styles.h1}>Payment</Text>
        <Text style={styles.muted}>Sensitive screen: taps and layout here are never recorded.</Text>
        <Block id="card_form" kind="input" />
        <Button
          id="pay_now"
          label="Pay now"
          onPress={() => {
            analytics.track('purchase_completed', { item_count: 1, currency: 'INR' });
            navigation.reset({ index: 0, routes: [{ name: 'home' }, { name: 'order_confirmed' }] });
          }}
        />
      </View>
    </LayoutScope>
  );
}

function Confirmed({ navigation }: Props<'order_confirmed'>) {
  return (
    <LayoutScope screenId="order_confirmed">
      <View style={styles.page}>
        <Title id="confirmed_title">Order confirmed</Title>
        <Button id="back_home" label="Back to shop" onPress={() => navigation.popToTop()} />
      </View>
    </LayoutScope>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  h1: { fontSize: 22, fontWeight: '700' },
  muted: { color: '#6b7280' },
  placeholder: { backgroundColor: '#e5e7eb', borderRadius: 8 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 12, gap: 8, borderWidth: 1, borderColor: '#e5e7eb' },
  cardText: { fontWeight: '600' },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  button: { backgroundColor: '#2f5fd0', paddingVertical: 12, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center' },
  buttonSubtle: { backgroundColor: '#eef2ff' },
  buttonText: { color: '#fff', fontWeight: '600' },
  buttonTextSubtle: { color: '#2f5fd0' },
  banner: { backgroundColor: '#111827', padding: 16, gap: 8 },
  bannerTitle: { color: '#fff', fontWeight: '700', fontSize: 16 },
  bannerBody: { color: '#d1d5db' },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 8, backgroundColor: '#f3f4f6' },
  footerText: { color: '#374151', fontSize: 12 },
  link: { padding: 4 },
  linkText: { color: '#2f5fd0', fontWeight: '600' },
  indicator: { position: 'absolute', top: 48, right: 12, zIndex: 10, elevation: 10, backgroundColor: '#e0569b', borderRadius: 99, paddingHorizontal: 10, paddingVertical: 4 },
  indicatorText: { color: '#fff', fontSize: 12, fontWeight: '700' },
});
