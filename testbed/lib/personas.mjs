// Scripted personas: realistic, repeatable user behaviour. Each one is a policy that picks the
// next action from what is on screen, plus its first-run choices (privacy consent, the system
// notification dialog, sign up or skip) and any network fault to inject.
// `expect` lists extra checks verify.mjs runs for that persona.

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const has = (avail, name) => avail.find((a) => a.name === name);
const anyProduct = (rng, avail) => pick(rng, avail.filter((a) => a.name.startsWith('open_product_')));

export const PERSONAS = {
  buyer: {
    about: 'Knows what they want: picks a product, adds to cart, types card details and pays.',
    consent: 'all',
    notifications: 'allow', signUp: true,
    maxSteps: 22,
    next(screen, avail, ctx) {
      if (ctx.done) return has(avail, 'quit');
      switch (screen) {
        case 'home': return ctx.rng() < 0.3 && !ctx.scrolled ? has(avail, 'scroll_feed') : anyProduct(ctx.rng, avail);
        case 'product': return has(avail, 'add_to_cart');
        case 'cart': return has(avail, 'checkout');
        case 'checkout': return has(avail, 'continue_to_payment');
        case 'payment': return ctx.typed ? has(avail, 'pay_now') : has(avail, 'type_card_details');
        case 'order_confirmed': ctx.done = true; return has(avail, 'back_to_shop');
        default: return has(avail, 'back');
      }
    },
  },

  window_shopper: {
    about: 'Browses several products, scrolls a lot, goes back and forth, never buys.',
    consent: 'all',
    notifications: 'later', signUp: false,
    maxSteps: 20,
    next(screen, avail, ctx) {
      if (ctx.shopStep >= 10) return has(avail, 'quit');
      if (screen === 'home') return ctx.rng() < 0.4 ? has(avail, 'scroll_feed') : anyProduct(ctx.rng, avail);
      if (screen === 'product') return ctx.rng() < 0.4 ? has(avail, 'scroll_product') : has(avail, 'back');
      return has(avail, 'back');
    },
  },

  cart_abandoner: {
    about: 'Gets all the way to payment, types the card number, then leaves without paying.',
    consent: 'all',
    notifications: 'deny', signUp: true,
    maxSteps: 18,
    next(screen, avail, ctx) {
      switch (screen) {
        case 'home': return anyProduct(ctx.rng, avail);
        case 'product': return has(avail, 'add_to_cart');
        case 'cart': return has(avail, 'checkout');
        case 'checkout': return has(avail, 'continue_to_payment');
        case 'payment': return ctx.typed ? has(avail, 'quit') : has(avail, 'type_card_details');
        default: return has(avail, 'quit');
      }
    },
  },

  frustrated: {
    about: 'Rage-taps the "Save for later" button that does nothing, hits an error, gives up.',
    consent: 'all',
    notifications: 'deny', signUp: false,
    maxSteps: 16,
    expect: { rageOn: 'wishlist', errors: 1 },
    next(screen, avail, ctx) {
      if (screen === 'home') return ctx.raged ? has(avail, 'quit') : anyProduct(ctx.rng, avail);
      if (screen === 'product' && !ctx.raged) return has(avail, 'rage_save_for_later');
      if (screen === 'product') return has(avail, 'add_to_cart');
      if (screen === 'cart') return has(avail, 'checkout');
      if (screen === 'checkout' && !ctx.errored) return has(avail, 'simulate_error');
      return has(avail, 'quit');
    },
  },

  privacy_conscious: {
    about: 'Taps "No thanks" on the privacy screen, then shops normally. Nothing at all may be sent.',
    consent: 'decline',
    notifications: 'deny', signUp: true,
    maxSteps: 16,
    expect: { noEvents: true },
    next: (...a) => PERSONAS.buyer.next(...a),
  },

  analytics_only: {
    about: 'Allows analytics but not replay: taps without x/y, no wireframe keyframes.',
    consent: 'analytics',
    notifications: 'allow', signUp: false,
    maxSteps: 18,
    expect: { noReplay: true },
    next: (...a) => PERSONAS.buyer.next(...a),
  },

  revoker: {
    about: 'Allows everything, browses, then taps "Turn off" and keeps browsing.',
    consent: 'all',
    notifications: 'later', signUp: true,
    maxSteps: 18,
    expect: { nothingAfterRevoke: true },
    next(screen, avail, ctx) {
      if (ctx.shopStep === 3 && !ctx.revoked) return has(avail, 'revoke');
      if (ctx.shopStep >= 8) return has(avail, 'quit');
      if (screen === 'home') return anyProduct(ctx.rng, avail);
      return has(avail, 'back');
    },
  },

  subway_rider: {
    about: 'Shops with no network; connection returns, they put the phone away, and open the app again later.',
    consent: 'all',
    notifications: 'allow', signUp: true,
    maxSteps: 22,
    network: { offlineFromStep: 0, onlineAtEnd: true },
    reopenLater: true,
    expect: { lossless: true },
    next: (...a) => PERSONAS.buyer.next(...a),
  },

  flaky_network: {
    about: 'Buys while 40% of uploads fail with 503: retries must deliver every event exactly once.',
    consent: 'all',
    notifications: 'allow', signUp: true,
    maxSteps: 22,
    network: { failRate: 0.4 },
    expect: { lossless: true },
    next: (...a) => PERSONAS.buyer.next(...a),
  },

  app_killer: {
    about: 'Browses offline, then the app is force-killed; on relaunch (online) the stored queue must be sent.',
    consent: 'all',
    notifications: 'later', signUp: false,
    maxSteps: 16,
    network: { offlineFromStep: 0 },
    killAndRelaunch: true,
    expect: { lossless: true },
    next(screen, avail, ctx) {
      if (ctx.shopStep >= 6) return has(avail, 'quit');
      if (screen === 'home') return anyProduct(ctx.rng, avail);
      if (screen === 'product') return has(avail, 'add_to_cart');
      return has(avail, 'back');
    },
  },
};

/** Personas run by `--mix default`, in this order. */
export const DEFAULT_MIX = [
  'buyer', 'window_shopper', 'cart_abandoner', 'frustrated', 'privacy_conscious',
  'analytics_only', 'revoker', 'subway_rider', 'flaky_network', 'app_killer',
];
