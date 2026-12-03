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
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { PermissionsAndroid, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

// Android emulator reaches the host machine via 10.0.2.2. Override with EXPO_PUBLIC_PIXELFREE_ENDPOINT.
const ENDPOINT =
  process.env.EXPO_PUBLIC_PIXELFREE_ENDPOINT ?? (Platform.OS === 'android' ? 'http://10.0.2.2:8090' : 'http://localhost:8090');

type Routes = {
  welcome: undefined;
  privacy: undefined;
  notifications: undefined;
  sign_up: undefined;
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

const ONBOARDED_KEY = 'shop.onboarded';

/**
 * First run (like a regular app after install):
 *   welcome → privacy (pixelfree consent) → notifications (system permission dialog) → sign_up → home
 * Later launches open the shop directly.
 */
function Root() {
  const navigationRef = useNavigationContainerRef<Routes>();
  const tracking = useNavigationTracking(navigationRef);
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  useEffect(() => {
    AsyncStorage.getItem(ONBOARDED_KEY).then((v) => setOnboarded(v === '1'));
  }, []);
  if (onboarded === null) return null; // reading local storage: a few ms
  return (
    <NavigationContainer ref={navigationRef} {...tracking}>
      <StatusBar style="auto" />
      <Stack.Navigator initialRouteName={onboarded ? 'home' : 'welcome'}>
        <Stack.Screen name="welcome" component={Welcome} options={{ title: 'Pixelfree Shop' }} />
        <Stack.Screen name="privacy" component={Privacy} options={{ title: 'Privacy' }} />
        <Stack.Screen name="notifications" component={Notifications} options={{ title: 'Notifications' }} />
        <Stack.Screen name="sign_up" component={SignUp} options={{ title: 'Account' }} />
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

/** Footer once the user opted in (the choice itself is made during onboarding). */
function ConsentBanner() {
  const [consent, setConsent] = useConsent();
  if (!(consent.analytics || consent.diagnostics)) return null;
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

// ---- onboarding (first run) ----------------------------------------------------------------

function Welcome({ navigation }: Props<'welcome'>) {
  return (
    <LayoutScope screenId="welcome">
      <ScrollView contentContainerStyle={styles.page}>
        <Title id="welcome_title">Welcome to Pixelfree Shop</Title>
        <Text style={styles.muted}>Everyday products, delivered fast. Let's get you set up — it takes 30 seconds.</Text>
        <Block id="welcome_art" kind="image" h={220} />
        <Button id="get_started" label="Get started" onPress={() => navigation.navigate('privacy')} />
      </ScrollView>
    </LayoutScope>
  );
}

/** The pixelfree consent choice, as an onboarding step. */
function Privacy({ navigation }: Props<'privacy'>) {
  const [, setConsent] = useConsent();
  const next = (c: { analytics: boolean; diagnostics: boolean; replay: boolean }) => {
    setConsent(c);
    navigation.navigate('notifications');
  };
  return (
    <LayoutScope screenId="privacy">
      <ScrollView contentContainerStyle={styles.page}>
        <Title id="privacy_title">Your privacy</Title>
        <Text style={styles.muted}>
          Help us improve the app? We record which screens you visit and what you tap — never your screen, audio or
          what you type. Replay additionally records where you tap, to draw a wireframe of your visit.
        </Text>
        <Button id="consent_all" label="Allow replay" onPress={() => next({ analytics: true, diagnostics: true, replay: true })} />
        <Button id="consent_analytics" label="Analytics only" subtle onPress={() => next({ analytics: true, diagnostics: true, replay: false })} />
        <Button id="consent_decline" label="No thanks" subtle onPress={() => next({ analytics: false, diagnostics: false, replay: false })} />
      </ScrollView>
    </LayoutScope>
  );
}

/** Asks for the Android 13+ runtime notification permission (system dialog). */
function Notifications({ navigation }: Props<'notifications'>) {
  const analytics = useAnalytics();
  const next = (granted: boolean) => {
    analytics.track('notifications_permission', { granted });
    navigation.navigate('sign_up');
  };
  const ask = async () => {
    if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
      const r = await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS' as never);
      next(r === PermissionsAndroid.RESULTS.GRANTED);
    } else {
      next(true);
    }
  };
  return (
    <LayoutScope screenId="notifications">
      <ScrollView contentContainerStyle={styles.page}>
        <Title id="notifications_title">Get order updates</Title>
        <Text style={styles.muted}>We'll let you know when your order ships and arrives. No marketing spam.</Text>
        <Button id="allow_notifications" label="Allow notifications" onPress={ask} />
        <Button id="notifications_later" label="Not now" subtle onPress={() => next(false)} />
      </ScrollView>
    </LayoutScope>
  );
}

function SignUp({ navigation }: Props<'sign_up'>) {
  const analytics = useAnalytics();
  const finish = async () => {
    await AsyncStorage.setItem(ONBOARDED_KEY, '1');
    navigation.reset({ index: 0, routes: [{ name: 'home' }] });
  };
  return (
    <LayoutScope screenId="sign_up">
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <Title id="sign_up_title">Create your account</Title>
        {/* Real inputs: the testbed types canary values here and checks they never leave the device. */}
        <TextInput style={styles.input} placeholder="Full name" autoComplete="off" />
        <TextInput style={styles.input} placeholder="Email" keyboardType="email-address" autoCapitalize="none" autoComplete="off" />
        <Button
          id="create_account"
          label="Create account"
          onPress={() => {
            analytics.track('sign_up_completed', { method: 'email' });
            finish();
          }}
        />
        <Button id="skip_sign_up" label="Skip for now" subtle onPress={finish} />
      </ScrollView>
    </LayoutScope>
  );
}

// ---- shop ------------------------------------------------------------------------------------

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
        {/* Real inputs: the testbed types canary values here and checks they never leave the device. */}
        <TrackedView analyticsId="card_form" kind="input" style={{ gap: 8 }}>
          <TextInput style={styles.input} placeholder="Card number" keyboardType="number-pad" autoComplete="off" />
          <TextInput style={styles.input} placeholder="Email" keyboardType="email-address" autoCapitalize="none" autoComplete="off" />
          <TextInput style={styles.input} placeholder="Name on card" autoComplete="off" />
        </TrackedView>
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
  input: { borderWidth: 1, borderColor: '#d1d5db', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: '#fff' },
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
