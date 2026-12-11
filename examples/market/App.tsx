import {
  AnalyticsProvider,
  LayoutScope,
  TrackedPressable,
  TrackedView,
  useAnalytics,
  useNavigationTracking,
  useScrollTracking,
} from '@pixelfree/react-native';
import { BottomTabBar, type BottomTabBarButtonProps, createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { type LinkingOptions, NavigationContainer, type NavigatorScreenParams, useFocusEffect, useNavigation, useNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackNavigationProp, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useCallback, useState } from 'react';
import { Image, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ConsentProvider, useSharedConsent } from './src/consent';
import { byId, CATEGORIES, inCategory, money, PER_PAGE, PHOTOS, type Product, PRODUCTS } from './src/products';
import { StoreProvider, useStore } from './src/store';

/** The web build is served by the analytics server itself. On a phone, set EXPO_PUBLIC_ANALYTICS_ENDPOINT (see README). */
const ENDPOINT =
  process.env.EXPO_PUBLIC_ANALYTICS_ENDPOINT ??
  (Platform.OS === 'web' ? window.location.origin : Platform.OS === 'android' ? 'http://10.0.2.2:4200' : 'http://localhost:4200');

type Tabs = { home: undefined; shop: undefined; cart: undefined; profile: undefined };
type Routes = {
  tabs: NavigatorScreenParams<Tabs>;
  category: { name: string; page?: number };
  product: { id: string };
  search: undefined;
  checkout: undefined;
  orders: undefined;
};
type Nav = NativeStackNavigationProp<Routes>;
type Props<K extends keyof Routes> = NativeStackScreenProps<Routes, K>;

const Stack = createNativeStackNavigator<Routes>();
const Tab = createBottomTabNavigator<Tabs>();

const linking: LinkingOptions<Routes> = {
  prefixes: [],
  config: {
    initialRouteName: 'tabs',
    screens: {
      tabs: { path: '', screens: { home: '', shop: 'shop', cart: 'cart', profile: 'profile' } },
      category: { path: 'category/:name/:page?', parse: { page: Number } },
      product: 'product/:id',
      search: 'search',
      checkout: 'checkout',
      orders: 'orders',
    },
  },
};

export default function App() {
  return (
    <SafeAreaProvider>
      <AnalyticsProvider config={{ projectKey: 'pk_market', endpoint: ENDPOINT, appVersion: '1.0.0', sendOnBackground: false, layoutKeyframes: false }}>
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
  // One line counts every page: home, shop, category, product, search, cart, checkout, orders, profile.
  const tracking = useNavigationTracking(navigationRef);
  return (
    <NavigationContainer ref={navigationRef} linking={Platform.OS === 'web' ? linking : undefined} documentTitle={{ formatter: () => 'Market' }} {...tracking}>
      <StatusBar style="dark" />
      <Stack.Navigator screenOptions={{ headerTintColor: C.ink, headerShadowVisible: false, headerStyle: { backgroundColor: C.bg }, contentStyle: { backgroundColor: C.bg } }}>
        <Stack.Screen name="tabs" component={TabsScreen} options={{ headerShown: false, title: 'Market' }} />
        <Stack.Screen name="category" component={CategoryPage} options={({ route }) => ({ title: route.params.name === 'All' ? 'All products' : route.params.name })} />
        <Stack.Screen name="product" component={ProductPage} options={{ title: '' }} />
        <Stack.Screen name="search" component={SearchPage} options={{ title: 'Search' }} />
        <Stack.Screen name="checkout" component={CheckoutPage} options={{ title: 'Checkout' }} />
        <Stack.Screen name="orders" component={OrdersPage} options={{ title: 'Your orders' }} />
      </Stack.Navigator>
      <ConsentSheet />
    </NavigationContainer>
  );
}

function TabsScreen() {
  const { count } = useStore();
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
        headerStyle: { backgroundColor: C.bg },
        headerTitleStyle: { fontWeight: '700', color: C.ink },
        tabBarActiveTintColor: C.accent,
        tabBarInactiveTintColor: C.muted,
        tabBarStyle: Platform.OS === 'web' ? { height: 62, paddingBottom: 8 } : undefined,
        sceneStyle: { backgroundColor: C.bg },
      }}
    >
      <Tab.Screen name="home" component={HomePage} options={{ tabBarButton: tabButton('home'), title: 'Market', tabBarLabel: 'Home', tabBarIcon: icon('⌂') }} />
      <Tab.Screen name="shop" component={ShopPage} options={{ tabBarButton: tabButton('shop'), title: 'Shop', tabBarIcon: icon('▦') }} />
      <Tab.Screen name="cart" component={CartPage} options={{ tabBarButton: tabButton('cart'), title: 'Cart', tabBarIcon: icon('▤'), tabBarBadge: count || undefined }} />
      <Tab.Screen name="profile" component={ProfilePage} options={{ tabBarButton: tabButton('profile'), title: 'Profile', tabBarIcon: icon('☺') }} />
    </Tab.Navigator>
  );
}

const tabButton = (name: string) => ({ children, onPress, style, 'aria-selected': selected }: BottomTabBarButtonProps) => (
  <TrackedPressable analyticsId={`tab_${name}`} role="tab" aria-selected={selected} onPress={onPress} style={style}>
    {children}
  </TrackedPressable>
);

// ───────────── pages ─────────────

function HomePage() {
  const navigation = useNavigation<Nav>();
  const star = PRODUCTS[26]!;
  return (
    <Page id="home">
      <TrackedPressable analyticsId="open_search" accessibilityRole="button" onPress={() => navigation.navigate('search')} style={s.searchBox}>
        <Text style={s.muted}>Search 28 products</Text>
      </TrackedPressable>
      <TrackedPressable analyticsId={`banner_${star.id}`} accessibilityRole="button" onPress={() => navigation.navigate('product', { id: star.id })} style={[s.banner, { backgroundColor: star.tint }]}>
        <TrackedView analyticsId={`banner_image_${star.id}`} kind="image" style={s.bannerArt}><Photo of={star} /></TrackedView>
        <Text style={s.h1}>{star.name}</Text>
        <Text style={s.muted}>{star.blurb}</Text>
      </TrackedPressable>
      <CategoryChips from="home" />
      <Text style={s.h2}>Popular now</Text>
      <Grid items={['p1', 'p20', 'p15', 'p23', 'p10', 'p18'].flatMap((id) => byId(id) ?? [])} />
    </Page>
  );
}

function ShopPage() {
  const navigation = useNavigation<Nav>();
  return (
    <Page id="shop">
      {CATEGORIES.map((c) => {
        const items = inCategory(c), first = items[c === 'All' ? 6 : 1] ?? items[0]!;
        return (
          <TrackedPressable key={c} analyticsId={`shop_${c.toLowerCase()}`} accessibilityRole="button" onPress={() => navigation.navigate('category', { name: c, page: 1 })} style={s.line}>
            <TrackedView analyticsId={`shop_image_${first.id}`} kind="image" style={[s.thumb, { backgroundColor: first.tint }]}><Photo of={first} /></TrackedView>
            <View style={{ flex: 1 }}>
              <Text style={s.name}>{c === 'All' ? 'All products' : c}</Text>
              <Text style={s.muted}>{items.length} products</Text>
            </View>
          </TrackedPressable>
        );
      })}
    </Page>
  );
}

/** Numbered pages: the category and the page number are sent, so each is counted. */
function CategoryPage({ route, navigation }: Props<'category'>) {
  const analytics = useAnalytics();
  const { name } = route.params, items = inCategory(name), last = Math.max(1, Math.ceil(items.length / PER_PAGE));
  const page = Math.min(last, Math.max(1, route.params.page || 1));
  useFocusEffect(useCallback(() => analytics.track('category_viewed', { category: name, page }), [analytics, name, page]));
  const to = (n: number) => navigation.setParams({ page: n });
  return (
    <Page id="category" key={`${name}${page}`}>
      <CategoryChips from="category" now={name} />
      <Grid items={items.slice((page - 1) * PER_PAGE, page * PER_PAGE)} />
      <View style={s.pager}>
        <PageButton id="page_previous" label="‹" hint="Previous page" off={page === 1} onPress={() => to(page - 1)} />
        {Array.from({ length: last }, (_, i) => i + 1).map((n) => (
          <PageButton key={n} id={`page_${n}`} label={String(n)} hint={`Page ${n}`} on={n === page} onPress={() => to(n)} />
        ))}
        <PageButton id="page_next" label="›" hint="Next page" off={page === last} onPress={() => to(page + 1)} />
      </View>
    </Page>
  );
}

function ProductPage({ route, navigation }: Props<'product'>) {
  const analytics = useAnalytics();
  const { add, toggleWish, wishlist } = useStore();
  const p = byId(route.params.id), id = p?.id;
  // Only the id is sent. The dashboard takes the name and photo from the shop's own product list.
  useFocusEffect(useCallback(() => {
    if (id) analytics.track('product_viewed', { product_id: id });
  }, [analytics, id]));
  if (!p) return <Page id="product"><Empty id="product_missing" text="This product is no longer available." /></Page>;
  const saved = wishlist.includes(p.id), similar = PRODUCTS.filter((x) => x.category === p.category && x.id !== p.id).slice(0, 2);
  return (
    <Page id="product">
      <TrackedView analyticsId="product_image" kind="image" style={[s.hero, { backgroundColor: p.tint }]}><Photo of={p} /></TrackedView>
      <TrackedView analyticsId="product_title" kind="text" style={{ gap: 4 }}>
        <Text style={s.muted}>{p.category}</Text>
        <Text style={s.h1}>{p.name}</Text>
        <Text style={s.price}>{money(p.price)}</Text>
      </TrackedView>
      <TrackedView analyticsId="product_description" kind="text"><Text style={s.body}>{p.blurb}</Text></TrackedView>
      <Button
        id="add_to_cart"
        label="Add to cart"
        onPress={() => {
          add(p.id);
          analytics.track('add_to_cart', { product_id: p.id });
          navigation.navigate('tabs', { screen: 'cart' });
        }}
      />
      <Button
        id="wishlist_toggle"
        label={saved ? 'Remove from saved' : 'Save for later'}
        subtle
        onPress={() => {
          toggleWish(p.id);
          if (!saved) analytics.track('saved_for_later', { product_id: p.id });
        }}
      />
      <Text style={s.h2}>More in {p.category}</Text>
      <Grid items={similar} push />
    </Page>
  );
}

function SearchPage() {
  const [text, setText] = useState('');
  const found = text.trim().length > 1 ? PRODUCTS.filter((p) => `${p.name} ${p.category}`.toLowerCase().includes(text.trim().toLowerCase())) : PRODUCTS.slice(8, 12);
  return (
    <Page id="search">
      {/* What people type is never sent. */}
      <TextInput value={text} onChangeText={setText} placeholder="Try lamp or camera" accessibilityLabel="Search" placeholderTextColor={C.muted} style={s.input} />
      <Text style={s.h2}>{text.trim().length > 1 ? `${found.length} found` : 'New in'}</Text>
      {found.length ? <Grid items={found} /> : <Empty id="search_empty" text="Nothing matches that. Try a shorter word." />}
    </Page>
  );
}

function CartPage() {
  const navigation = useNavigation<Nav>();
  const { cart, total, setQty } = useStore();
  const lines = Object.entries(cart).flatMap(([id, qty]) => {
    const p = byId(id);
    return p ? [{ p, qty }] : [];
  });
  if (!lines.length) {
    return (
      <Page id="cart">
        <Empty id="cart_empty" text="Your cart is empty." />
        <Button id="start_shopping" label="Go to shop" onPress={() => navigation.navigate('tabs', { screen: 'shop' })} />
      </Page>
    );
  }
  return (
    <Page id="cart">
      {lines.map(({ p, qty }) => (
        <TrackedView key={p.id} analyticsId={`cart_line_${p.id}`} kind="card" style={s.line}>
          <TrackedView analyticsId={`line_image_${p.id}`} kind="image" style={[s.thumb, { backgroundColor: p.tint }]}><Photo of={p} /></TrackedView>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={s.name}>{p.name}</Text>
            <Text style={s.muted}>{money(p.price)}</Text>
          </View>
          <PageButton id={`less_${p.id}`} label="−" hint={`Remove one ${p.name}`} onPress={() => setQty(p.id, qty - 1)} />
          <Text style={s.qty}>{qty}</Text>
          <PageButton id={`more_${p.id}`} label="+" hint={`Add one ${p.name}`} onPress={() => setQty(p.id, qty + 1)} />
        </TrackedView>
      ))}
      <View style={s.totalRow}>
        <Text style={s.name}>Total</Text>
        <Text style={s.price}>{money(total)}</Text>
      </View>
      <Button id="go_to_checkout" label="Go to checkout" onPress={() => navigation.navigate('checkout')} />
    </Page>
  );
}

const PAY = ['Cash on delivery', 'UPI', 'Card'];

function CheckoutPage({ navigation }: Props<'checkout'>) {
  const analytics = useAnalytics();
  const { total, count, placeOrder } = useStore();
  const [pay, setPay] = useState(0);
  return (
    <Page id="checkout">
      <Text style={s.h2}>How would you like to pay?</Text>
      {PAY.map((label, i) => (
        <TrackedPressable key={label} analyticsId={`pay_${label.toLowerCase().replaceAll(' ', '_')}`} accessibilityRole="radio" accessibilityState={{ checked: i === pay }} onPress={() => setPay(i)} style={[s.line, i === pay && s.lineOn]}>
          <View style={[s.radio, i === pay && { borderColor: C.accent, borderWidth: 6 }]} />
          <Text style={s.name}>{label}</Text>
        </TrackedPressable>
      ))}
      <View style={s.totalRow}>
        <Text style={s.name}>{count} items</Text>
        <Text style={s.price}>{money(total)}</Text>
      </View>
      <Button
        id="place_order"
        label="Place order"
        onPress={() => {
          if (!count) return;
          analytics.track('order_placed', { payment: PAY[pay]!, items: count });
          placeOrder();
          navigation.popTo('orders');
        }}
      />
    </Page>
  );
}

function OrdersPage() {
  const { orders } = useStore();
  return (
    <Page id="orders">
      {orders.length ? orders.map((n, i) => (
        <TrackedView key={orders.length - i} analyticsId={`order_${i + 1}`} kind="card" style={s.line}>
          <View style={{ flex: 1 }}>
            <Text style={s.name}>Order {orders.length - i}</Text>
            <Text style={s.muted}>{n} {n === 1 ? 'item' : 'items'}, on its way</Text>
          </View>
        </TrackedView>
      )) : <Empty id="orders_empty" text="No orders yet." />}
    </Page>
  );
}

function ProfilePage() {
  const navigation = useNavigation<Nav>();
  const { orders, wishlist } = useStore();
  const saved = wishlist.flatMap((id) => byId(id) ?? []);
  return (
    <Page id="profile">
      <TrackedView analyticsId="profile_header" kind="card" style={s.line}>
        <View style={s.avatar}><Text style={{ fontSize: 26 }}>🙂</Text></View>
        <View>
          <Text style={s.h1}>Guest shopper</Text>
          <Text style={s.muted}>Demo account</Text>
        </View>
      </TrackedView>
      <Button id="open_orders" label={`Your orders (${orders.length})`} subtle onPress={() => navigation.navigate('orders')} />
      <Text style={s.h2}>Saved for later</Text>
      {saved.length ? <Grid items={saved} /> : <Text style={s.muted}>Tap “Save for later” on a product to keep it here.</Text>}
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
      <Text style={s.name}>Help improve Market?</Text>
      <Text style={s.muted}>Share which pages you open and where you tap. We never take screenshots or see what you type.</Text>
      <Button id="consent_allow" label="Allow" onPress={() => choose(true)} />
      <Button id="consent_decline" label="No thanks" subtle onPress={() => choose(false)} />
    </SafeAreaView>
  );
}

// ───────────── building blocks ─────────────

/** A scrolling page that reports its layout and how far it was scrolled. */
function Page({ id, children }: { id: keyof Tabs | Exclude<keyof Routes, 'tabs'>; children: ReactNode }) {
  const scroll = useScrollTracking(`${id}_scroll`);
  return (
    <LayoutScope screenId={id}>
      <ScrollView {...scroll} contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">{children}</ScrollView>
    </LayoutScope>
  );
}

function CategoryChips({ from, now }: { from: 'home' | 'category'; now?: string }) {
  const navigation = useNavigation<Nav>();
  return (
    <View style={s.chips}>
      {CATEGORIES.map((c) => (
        <TrackedPressable
          key={c}
          analyticsId={`category_${c.toLowerCase()}`}
          accessibilityRole="button"
          accessibilityState={{ selected: c === now }}
          onPress={() => (from === 'home' ? navigation.navigate('category', { name: c, page: 1 }) : navigation.setParams({ name: c, page: 1 }))}
          style={[s.chip, c === now && s.chipOn]}
        >
          <Text style={[s.chipText, c === now && { color: '#fff' }]}>{c}</Text>
        </TrackedPressable>
      ))}
    </View>
  );
}

function Photo({ of: p }: { of: Product }) {
  return <Image source={PHOTOS[p.id]} style={s.photo} resizeMode="cover" accessibilityLabel={p.name} />;
}

function Grid({ items, push }: { items: Product[]; push?: boolean }) {
  const navigation = useNavigation<Nav>();
  return (
    <View style={s.grid}>
      {items.map((p) => (
        <TrackedPressable key={p.id} analyticsId={`product_card_${p.id}`} accessibilityRole="button" onPress={() => (push ? navigation.push('product', { id: p.id }) : navigation.navigate('product', { id: p.id }))} style={s.card}>
          <TrackedView analyticsId={`card_image_${p.id}`} kind="image" style={[s.cardArt, { backgroundColor: p.tint }]}><Photo of={p} /></TrackedView>
          <Text style={s.name} numberOfLines={1}>{p.name}</Text>
          <Text style={s.muted}>{money(p.price)}</Text>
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

function PageButton({ id, label, hint, on, off, onPress }: { id: string; label: string; hint: string; on?: boolean; off?: boolean; onPress: () => void }) {
  return (
    <TrackedPressable analyticsId={id} accessibilityRole="button" accessibilityLabel={hint} accessibilityState={{ selected: !!on, disabled: !!off }} disabled={off} hitSlop={4} onPress={onPress} style={[s.round, on && s.chipOn, off && { opacity: 0.35 }]}>
      <Text style={[s.name, on && { color: '#fff' }]}>{label}</Text>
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

const C = { ink: '#1E2420', muted: '#5F6B64', accent: '#0F6B4F', bg: '#F5F7F5', card: '#FFFFFF' };

const s = StyleSheet.create({
  page: { padding: 16, gap: 16, paddingBottom: 40, width: '100%', maxWidth: 640, alignSelf: 'center' },
  h1: { fontSize: 22, fontWeight: '700', color: C.ink },
  h2: { fontSize: 17, fontWeight: '700', color: C.ink, marginTop: 6 },
  name: { fontSize: 15, fontWeight: '600', color: C.ink },
  body: { fontSize: 16, lineHeight: 23, color: C.ink },
  muted: { fontSize: 13, lineHeight: 18, color: C.muted },
  price: { fontSize: 19, fontWeight: '700', color: C.ink },
  searchBox: { backgroundColor: C.card, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 13 },
  input: { backgroundColor: C.card, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, fontSize: 16, color: C.ink },
  banner: { borderRadius: 18, padding: 16, gap: 4 },
  bannerArt: { height: 170, borderRadius: 12, overflow: 'hidden', marginBottom: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20, backgroundColor: C.card },
  chipOn: { backgroundColor: C.accent },
  chipText: { fontSize: 14, fontWeight: '600', color: C.ink },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 14 },
  card: { width: '48%', backgroundColor: C.card, borderRadius: 14, padding: 10, gap: 3 },
  photo: { width: '100%', height: '100%' },
  cardArt: { height: 130, borderRadius: 10, overflow: 'hidden', marginBottom: 6 },
  hero: { height: 300, borderRadius: 18, overflow: 'hidden' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.card, borderRadius: 14, padding: 12, borderWidth: 2, borderColor: C.card },
  lineOn: { borderColor: C.accent },
  thumb: { width: 60, height: 60, borderRadius: 10, overflow: 'hidden' },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: '#A9B2AC' },
  qty: { minWidth: 20, textAlign: 'center', fontSize: 15, fontWeight: '600', color: C.ink },
  pager: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 4, paddingTop: 4 },
  round: { minWidth: 34, height: 34, borderRadius: 17, backgroundColor: '#E9EEEA', alignItems: 'center', justifyContent: 'center' },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 4 },
  button: { backgroundColor: C.accent, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  buttonSubtle: { backgroundColor: '#E2E9E4' },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  empty: { paddingVertical: 56, paddingHorizontal: 24 },
  avatar: { width: 54, height: 54, borderRadius: 27, backgroundColor: '#DDEBE3', alignItems: 'center', justifyContent: 'center' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: C.card, padding: 18, gap: 10, borderTopLeftRadius: 20, borderTopRightRadius: 20, boxShadow: '0 -4px 24px rgba(27,33,48,0.16)' },
});
