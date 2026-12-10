import { BottomTabBar, type BottomTabBarButtonProps, createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { type LinkingOptions, NavigationContainer, type NavigatorScreenParams, useNavigation, useNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackNavigationProp, type NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  AnalyticsProvider,
  LayoutScope,
  TrackedPressable,
  TrackedView,
  useAnalytics,
  useNavigationTracking,
  useScrollTracking,
} from '@pixelfree/react-native';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ConsentProvider, useSharedConsent } from './src/consent';
import { byId, CATEGORIES, money, type Product, PRODUCTS } from './src/products';
import { StoreProvider, useStore } from './src/store';

/**
 * Where events go. The web build is served by the backend itself, so it uses its own origin.
 * On a phone set EXPO_PUBLIC_ANALYTICS_ENDPOINT to the tunnel URL (see README).
 */
const ENDPOINT =
  process.env.EXPO_PUBLIC_ANALYTICS_ENDPOINT ??
  (Platform.OS === 'web' ? window.location.origin : Platform.OS === 'android' ? 'http://10.0.2.2:4100' : 'http://localhost:4100');

type Tabs = { home: undefined; wishlist: undefined; cart: undefined; profile: undefined };
type Routes = { tabs: NavigatorScreenParams<Tabs>; product: { id: string } };
type Nav = NativeStackNavigationProp<Routes>;

const Stack = createNativeStackNavigator<Routes>();
const Tab = createBottomTabNavigator<Tabs>();

/** Gives each page a URL on web, so the browser's Back button moves inside the shop. */
const linking: LinkingOptions<Routes> = {
  prefixes: [],
  config: {
    initialRouteName: 'tabs',
    screens: {
      tabs: { path: '', screens: { home: '', wishlist: 'wishlist', cart: 'cart', profile: 'profile' } },
      product: 'product/:id',
    },
  },
};

export default function App() {
  return (
    <SafeAreaProvider>
      <AnalyticsProvider
        config={{
          projectKey: 'pk_mini_shop',
          endpoint: ENDPOINT,
          appVersion: '1.0.0',
          flushAt: 10,
          flushIntervalMs: 4000,
          debug: true,
        }}
      >
        <ConsentProvider>
          <StoreProvider>
            <Root />
          </StoreProvider>
        </ConsentProvider>
      </AnalyticsProvider>
    </SafeAreaProvider>
  );
}

function Root() {
  const navigationRef = useNavigationContainerRef<Routes>();
  // One line gives every screen_view event: home, product, wishlist, cart, profile.
  const tracking = useNavigationTracking(navigationRef);
  return (
    <NavigationContainer ref={navigationRef} linking={Platform.OS === 'web' ? linking : undefined} {...tracking}>
      <StatusBar style="dark" />
      <Stack.Navigator screenOptions={{ headerTintColor: C.ink, headerShadowVisible: false, contentStyle: { backgroundColor: C.bg } }}>
        <Stack.Screen name="tabs" component={TabsScreen} options={{ headerShown: false, title: 'Mini Shop' }} />
        <Stack.Screen name="product" component={ProductPage} options={{ title: 'Product' }} />
      </Stack.Navigator>
      <ConsentSheet />
    </NavigationContainer>
  );
}

function TabsScreen() {
  const { count, wishlist } = useStore();
  const icon = (glyph: string) => ({ color }: { color: string }) => <Text style={{ fontSize: 20, lineHeight: 24, color }}>{glyph}</Text>;
  return (
    <Tab.Navigator
      // Inside the open page's scope, so the tab bar is part of that page's layout.
      tabBar={(props) => (
        <LayoutScope screenId={props.state.routeNames[props.state.index] ?? 'home'}>
          <BottomTabBar {...props} />
        </LayoutScope>
      )}
      screenOptions={{
        headerShadowVisible: false,
        headerTitleStyle: { fontWeight: '700', color: C.ink },
        tabBarActiveTintColor: C.accent,
        tabBarInactiveTintColor: C.muted,
        tabBarStyle: Platform.OS === 'web' ? { height: 62, paddingBottom: 8 } : undefined,
        sceneStyle: { backgroundColor: C.bg },
      }}
    >
      <Tab.Screen name="home" component={HomePage} options={{ tabBarButton: tabButton('home'), title: 'Mini Shop', tabBarLabel: 'Home', tabBarIcon: icon('⌂') }} />
      <Tab.Screen name="wishlist" component={WishlistPage} options={{ tabBarButton: tabButton('wishlist'), title: 'Wishlist', tabBarIcon: icon('♡'), tabBarBadge: wishlist.length || undefined }} />
      <Tab.Screen name="cart" component={CartPage} options={{ tabBarButton: tabButton('cart'), title: 'Cart', tabBarIcon: icon('▤'), tabBarBadge: count || undefined }} />
      <Tab.Screen name="profile" component={ProfilePage} options={{ tabBarButton: tabButton('profile'), title: 'Profile', tabBarIcon: icon('☺') }} />
    </Tab.Navigator>
  );
}

/** Records tab taps under a readable id (tab_cart) instead of a screen position. */
const tabButton = (name: string) => ({ children, onPress, style, 'aria-selected': selected }: BottomTabBarButtonProps) => (
  <TrackedPressable analyticsId={`tab_${name}`} role="tab" aria-selected={selected} onPress={onPress} style={style}>
    {children}
  </TrackedPressable>
);

// ───────────── pages ─────────────

function HomePage() {
  const [cat, setCat] = useState<(typeof CATEGORIES)[number]>('All');
  const analytics = useAnalytics();
  const items = PRODUCTS.filter((p) => cat === 'All' || p.category === cat);
  return (
    <Page id="home">
      <View style={s.chips}>
        {CATEGORIES.map((c) => (
          <TrackedPressable
            key={c}
            analyticsId={`category_${c.toLowerCase()}`}
            accessibilityRole="button"
            accessibilityState={{ selected: c === cat }}
            onPress={() => {
              setCat(c);
              analytics.track('category_selected', { category: c });
            }}
            style={[s.chip, c === cat && s.chipOn]}
          >
            <Text style={[s.chipText, c === cat && { color: '#fff' }]}>{c}</Text>
          </TrackedPressable>
        ))}
      </View>
      <ProductGrid items={items} />
    </Page>
  );
}

function WishlistPage() {
  const { wishlist } = useStore();
  const items = wishlist.map(byId).filter((p): p is Product => !!p);
  return (
    <Page id="wishlist">
      {items.length ? <ProductGrid items={items} /> : <Empty id="wishlist_empty" text="Nothing saved yet. Tap “Save to wishlist” on any product." />}
    </Page>
  );
}

function ProductPage({ route, navigation }: NativeStackScreenProps<Routes, 'product'>) {
  const analytics = useAnalytics();
  const { add, toggleWish, wishlist } = useStore();
  const p = byId(route.params?.id);
  if (!p) return <Empty id="product_missing" text="This product is no longer available." />;
  const saved = wishlist.includes(p.id);
  return (
    <Page id="product">
      <TrackedView analyticsId="product_image" kind="image" style={[s.hero, { backgroundColor: p.tint }]}>
        <Text style={{ fontSize: 110 }}>{p.emoji}</Text>
      </TrackedView>
      <TrackedView analyticsId="product_title" kind="text" style={{ gap: 4 }}>
        <Text style={s.muted}>{p.category}</Text>
        <Text style={s.h1}>{p.name}</Text>
        <Text style={s.price}>{money(p.price)}</Text>
      </TrackedView>
      <TrackedView analyticsId="product_description" kind="text">
        <Text style={s.body}>{p.blurb}</Text>
      </TrackedView>
      <Button
        id="add_to_cart"
        label="Add to cart"
        onPress={() => {
          add(p.id);
          analytics.track('add_to_cart', { product_id: p.id, price: p.price, currency: 'INR' });
          navigation.navigate('tabs', { screen: 'cart' });
        }}
      />
      <Button
        id="wishlist_toggle"
        label={saved ? 'Remove from wishlist' : 'Save to wishlist'}
        subtle
        onPress={() => {
          toggleWish(p.id);
          analytics.track(saved ? 'wishlist_removed' : 'wishlist_added', { product_id: p.id });
        }}
      />
    </Page>
  );
}

function CartPage() {
  const analytics = useAnalytics();
  const { cart, count, total, setQty, placeOrder } = useStore();
  const [placed, setPlaced] = useState(false);
  const lines = Object.entries(cart).flatMap(([id, qty]) => {
    const p = byId(id);
    return p ? [{ p, qty }] : [];
  });
  if (!lines.length) {
    return (
      <Page id="cart">
        <Empty id="cart_empty" text={placed ? 'Order placed. Thank you!' : 'Your cart is empty.'} />
      </Page>
    );
  }
  return (
    <Page id="cart">
      {lines.map(({ p, qty }) => (
        <TrackedView key={p.id} analyticsId={`cart_line_${p.id}`} kind="card" style={s.line}>
          <TrackedView analyticsId={`line_image_${p.id}`} kind="image" style={[s.thumb, { backgroundColor: p.tint }]}>
            <Text style={{ fontSize: 30 }}>{p.emoji}</Text>
          </TrackedView>
          <TrackedView analyticsId={`line_text_${p.id}`} kind="text" style={{ flex: 1, gap: 2 }}>
            <Text style={s.name}>{p.name}</Text>
            <Text style={s.muted}>{money(p.price)}</Text>
          </TrackedView>
          <Step id={`qty_minus_${p.id}`} label="−" hint={`Remove one ${p.name}`} onPress={() => setQty(p.id, qty - 1)} />
          <Text style={s.qty}>{qty}</Text>
          <Step id={`qty_plus_${p.id}`} label="+" hint={`Add one ${p.name}`} onPress={() => setQty(p.id, qty + 1)} />
        </TrackedView>
      ))}
      <TrackedView analyticsId="cart_total" kind="text" style={s.totalRow}>
        <Text style={s.name}>Total</Text>
        <Text style={s.price}>{money(total)}</Text>
      </TrackedView>
      <Button
        id="place_order"
        label="Place order"
        onPress={() => {
          analytics.track('purchase_completed', { item_count: count, total, currency: 'INR' });
          placeOrder();
          setPlaced(true);
        }}
      />
    </Page>
  );
}

function ProfilePage() {
  const { orders, wishlist, count } = useStore();
  const analytics = useAnalytics();
  const consent = useSharedConsent();
  return (
    <Page id="profile">
      <TrackedView analyticsId="profile_header" kind="card" style={s.profile}>
        <View style={s.avatar}><Text style={{ fontSize: 30 }}>🙂</Text></View>
        <View>
          <Text style={s.h1}>Guest shopper</Text>
          <Text style={s.muted}>Test account</Text>
        </View>
      </TrackedView>
      <View style={s.stats}>
        {([['Orders', orders], ['Saved', wishlist.length], ['In cart', count]] as const).map(([label, n]) => (
          <TrackedView key={label} analyticsId={`stat_${label.toLowerCase().replace(' ', '_')}`} kind="card" style={s.stat}>
            <Text style={s.h1}>{n}</Text>
            <Text style={s.muted}>{label}</Text>
          </TrackedView>
        ))}
      </View>
      <TrackedView analyticsId="usage_data_setting" kind="card" style={s.line}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={s.name}>Share usage data</Text>
          <Text style={s.muted}>Pages and taps only. No screenshots, nothing you type.</Text>
        </View>
        <Switch testID="consent_switch" accessibilityLabel="Share usage data" value={consent.on} onValueChange={consent.choose} trackColor={{ true: C.accent, false: '#C9CDD6' }} thumbColor="#FFFFFF" {...webSwitch} />
      </TrackedView>
      <Button id="report_problem" label="Send a test error" subtle onPress={() => analytics.captureError(new TypeError('message is never sent'), true)} />
    </Page>
  );
}

// ───────────── consent ─────────────

/** The SDK collects nothing until the user chooses here. */
function ConsentSheet() {
  const { on, answered, choose } = useSharedConsent();
  if (on || answered !== false) return null;
  return (
    <SafeAreaView edges={['bottom']} style={s.sheet}>
      <Text style={s.name}>Help improve Mini Shop?</Text>
      <Text style={s.muted}>Share which pages you open and which buttons you tap. We never take screenshots or see what you type.</Text>
      <Button id="consent_allow" label="Allow" onPress={() => choose(true)} />
      <Button id="consent_decline" label="No thanks" subtle onPress={() => choose(false)} />
    </SafeAreaView>
  );
}

// ───────────── building blocks ─────────────

/** Scrolling page: layout capture and scroll tracking for free. */
function Page({ id, children }: { id: string; children: ReactNode }) {
  const scroll = useScrollTracking(`${id}_scroll`);
  return (
    <LayoutScope screenId={id}>
      <ScrollView {...scroll} contentContainerStyle={s.page}>{children}</ScrollView>
    </LayoutScope>
  );
}

function ProductGrid({ items }: { items: Product[] }) {
  const navigation = useNavigation<Nav>();
  return (
    <View style={s.grid}>
      {items.map((p) => (
        <TrackedPressable key={p.id} analyticsId={`product_card_${p.id}`} accessibilityRole="button" onPress={() => navigation.navigate('product', { id: p.id })} style={s.card}>
          <TrackedView analyticsId={`card_image_${p.id}`} kind="image" style={[s.cardArt, { backgroundColor: p.tint }]}>
            <Text style={{ fontSize: 52 }}>{p.emoji}</Text>
          </TrackedView>
          <TrackedView analyticsId={`card_text_${p.id}`} kind="text" style={{ gap: 4 }}>
            <Text style={s.name} numberOfLines={1}>{p.name}</Text>
            <Text style={s.muted}>{money(p.price)}</Text>
          </TrackedView>
        </TrackedPressable>
      ))}
    </View>
  );
}

function Button({ id, label, onPress, subtle }: { id: string; label: string; onPress: () => void; subtle?: boolean }) {
  return (
    <TrackedPressable analyticsId={id} accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.button, subtle && s.buttonSubtle, pressed && { opacity: 0.6 }]}>
      <Text style={[s.buttonText, subtle && { color: C.ink }]}>{label}</Text>
    </TrackedPressable>
  );
}

function Step({ id, label, hint, onPress }: { id: string; label: string; hint: string; onPress: () => void }) {
  return (
    <TrackedPressable analyticsId={id} accessibilityRole="button" accessibilityLabel={hint} hitSlop={6} onPress={onPress} style={s.step}>
      <Text style={s.name}>{label}</Text>
    </TrackedPressable>
  );
}

function Empty({ id, text }: { id: string; text: string }) {
  return (
    <TrackedView analyticsId={id} kind="text" style={s.empty}>
      <Text style={[s.body, { textAlign: 'center' }]}>{text}</Text>
    </TrackedView>
  );
}

/** react-native-web colours the "on" thumb separately (teal by default). */
const webSwitch = Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF' } : {};

const C = { ink: '#1B2130', muted: '#646C7C', accent: '#2747C7', bg: '#F6F7F9', card: '#FFFFFF' };

const s = StyleSheet.create({
  page: { padding: 16, gap: 16, paddingBottom: 40, width: '100%', maxWidth: 640, alignSelf: 'center' },
  h1: { fontSize: 22, fontWeight: '700', color: C.ink },
  name: { fontSize: 15, fontWeight: '600', color: C.ink },
  body: { fontSize: 16, lineHeight: 23, color: C.ink },
  muted: { fontSize: 13, lineHeight: 18, color: C.muted },
  price: { fontSize: 19, fontWeight: '700', color: C.ink },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20, backgroundColor: C.card },
  chipOn: { backgroundColor: C.accent },
  chipText: { fontSize: 14, fontWeight: '600', color: C.ink },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 14 },
  card: { width: '48%', backgroundColor: C.card, borderRadius: 14, padding: 10, gap: 4 },
  cardArt: { height: 120, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  hero: { height: 280, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: C.card, borderRadius: 14, padding: 12 },
  thumb: { width: 56, height: 56, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  qty: { minWidth: 20, textAlign: 'center', fontSize: 15, fontWeight: '600', color: C.ink },
  step: { width: 34, height: 34, borderRadius: 17, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center' },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 4 },
  button: { backgroundColor: C.accent, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  buttonSubtle: { backgroundColor: '#E6E9F0' },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  empty: { paddingVertical: 60, paddingHorizontal: 24 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: C.card, borderRadius: 14, padding: 16 },
  avatar: { width: 60, height: 60, borderRadius: 30, backgroundColor: '#E4EAFB', alignItems: 'center', justifyContent: 'center' },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, backgroundColor: C.card, borderRadius: 14, padding: 14, alignItems: 'center' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: C.card, padding: 18, gap: 10, borderTopLeftRadius: 20, borderTopRightRadius: 20, boxShadow: '0 -4px 24px rgba(27,33,48,0.16)' },
});
