// What the bot knows about the example shop apps (expo-shop, flutter-shop, android-shop all
// share the same labels and ids). This is the *ground truth*: which screen is showing, and
// what pixelfree is expected to record when a given button is tapped.

export const APPS = {
  rn: { pkg: 'dev.pixelfree.example.exposhop', toolkit: 'react_native' },
  flutter: { pkg: 'dev.pixelfree.example.flutter_shop', toolkit: 'flutter' },
  android: { pkg: 'dev.pixelfree.example.shop', toolkit: 'android_views' },
};

/** Screens, detected by a label only that screen shows. Order matters (most specific first). */
export const SCREENS = [
  // Android's own runtime-permission dialog (not an app screen: never reported by the SDK).
  { id: 'system_permission', signature: /^Don.t allow$/i, system: true },
  // First-run onboarding.
  { id: 'welcome', signature: /^Welcome to Pixelfree Shop$/, onboarding: true },
  { id: 'privacy', signature: /^Your privacy$/, onboarding: true },
  { id: 'notifications', signature: /^Get order updates$/, onboarding: true },
  { id: 'sign_up', signature: /^Create your account$/, onboarding: true },
  { id: 'order_confirmed', signature: /^Order confirmed$/ },
  { id: 'payment', signature: /^Pay now$/, sensitive: true },
  { id: 'checkout', signature: /^Continue to payment$/ },
  { id: 'cart', signature: /^Your cart$/ },
  { id: 'product', signature: /^Add to cart$/ },
  { id: 'home', signature: /^Featured$|^Product \d$/ },
];

/**
 * Actions per screen. `target` = tap target_id pixelfree must record (null = must NOT record,
 * e.g. on the sensitive payment screen). `custom` = custom event the app sends.
 */
export const ACTIONS = {
  welcome: [{ name: 'get_started', label: /^Get started$/, target: 'get_started' }],
  // Consent buttons are tapped *before* consent exists, so they are never recorded.
  privacy: [
    { name: 'allow_replay', label: /^Allow replay$/, consent: 'all' },
    { name: 'analytics_only', label: /^Analytics( only)?$/, consent: 'analytics' },
    { name: 'no_thanks', label: /^No thanks$/, consent: 'decline' },
  ],
  notifications: [
    { name: 'allow_notifications', label: /^Allow notifications$/, target: 'allow_notifications' },
    { name: 'not_now', label: /^Not now$/, target: 'notifications_later', custom: 'notifications_permission' },
  ],
  system_permission: [
    { name: 'system_allow', label: /^Allow$/i, custom: 'notifications_permission' },
    { name: 'system_deny', label: /^Don.t allow$/i, custom: 'notifications_permission' },
  ],
  sign_up: [
    { name: 'type_account_details', typeInto: true, target: null },
    { name: 'create_account', label: /^Create account$/, target: 'create_account', custom: 'sign_up_completed' },
    { name: 'skip_sign_up', label: /^Skip for now$/, target: 'skip_sign_up' },
  ],
  home: [
    ...[1, 2, 3, 4, 5, 6].map((i) => ({ name: `open_product_${i}`, label: new RegExp(`^Product ${i}$`), target: `product_card_${i}` })),
    { name: 'scroll_feed', scroll: true, scrollTarget: 'home_feed' },
  ],
  product: [
    { name: 'add_to_cart', label: /^Add to cart$/, target: 'add_to_cart', custom: 'add_to_cart' },
    { name: 'save_for_later', label: /Save for later$/, target: 'wishlist' },
    { name: 'rage_save_for_later', label: /Save for later$/, target: 'wishlist', rage: 5 },
    { name: 'scroll_product', scroll: true, scrollTarget: 'product_scroll' },
  ],
  cart: [{ name: 'checkout', label: /^Checkout$/, target: 'checkout' }],
  checkout: [
    { name: 'continue_to_payment', label: /^Continue to payment$/, target: 'go_to_payment' },
    { name: 'simulate_error', label: /^Simulate handled error$/, target: 'simulate_error', error: true },
  ],
  payment: [
    { name: 'type_card_details', typeInto: true, target: null },
    { name: 'pay_now', label: /^Pay now$/, target: null, custom: 'purchase_completed' },
  ],
  order_confirmed: [{ name: 'back_to_shop', label: /^Back to shop$/, target: 'back_home' }],
};

/** Always available. */
export const COMMON_ACTIONS = [
  { name: 'back', back: true },
  { name: 'quit', quit: true },
];

export const CONSENT = {
  all: { analytics: true, diagnostics: true, replay: true },
  analytics: { analytics: true, diagnostics: true, replay: false },
  decline: { analytics: false, diagnostics: false, replay: false },
};
export const REVOKE = /^Turn off$/;

/**
 * Canary values the bot types into the payment form. If any of these strings ever shows
 * up in the bytes the SDK sends, the "no typed text" privacy promise is broken.
 */
export const CANARIES = ['4242424242424242', 'canary.user@pixelfree.test', 'CANARY-Rahul-Sharma'];

export function detectScreen(nodes) {
  for (const s of SCREENS) if (nodes.some((n) => s.signature.test(n.label))) return s.id;
  return null;
}

export const screenInfo = (id) => SCREENS.find((s) => s.id === id) ?? {};

/**
 * Default first-run behaviour for scripted personas (AI personas decide for themselves).
 * prefs: { consent: 'all'|'analytics'|'decline', notifications: 'allow'|'deny'|'later', signUp: bool }
 */
export function onboardingChoice(screen, avail, prefs, ctx) {
  const by = (n) => avail.find((a) => a.name === n);
  switch (screen) {
    case 'welcome': return by('get_started');
    case 'privacy': return by({ all: 'allow_replay', analytics: 'analytics_only', decline: 'no_thanks' }[prefs.consent]);
    case 'notifications': return prefs.notifications === 'later' ? by('not_now') : by('allow_notifications');
    case 'system_permission': return prefs.notifications === 'deny' ? by('system_deny') : by('system_allow');
    case 'sign_up':
      if (prefs.signUp === false) return by('skip_sign_up');
      return ctx.typedAccount ? by('create_account') : by('type_account_details');
    default: return null;
  }
}
