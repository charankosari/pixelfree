# @pixelfree/react-native

Privacy-first, **screenshot-free** analytics for React Native and Expo. The SDK records
navigation, taps and scrolls as small semantic events. It never captures screenshots,
video, audio or typed text.

## Install

```bash
npm install @pixelfree/react-native @react-native-async-storage/async-storage
# Expo: npx expo install @react-native-async-storage/async-storage
```

The SDK is pure JS and works in Expo Go.

## Setup

```tsx
import { AnalyticsProvider } from '@pixelfree/react-native';

export default function App() {
  return (
    <AnalyticsProvider
      config={{
        projectKey: 'pk_demo_local',
        endpoint: 'https://analytics.example.com',
        appVersion: '1.0.0',
        sensitiveScreens: ['Login', 'Payment'],
      }}
    >
      <RootNavigator />
    </AnalyticsProvider>
  );
}
```

### Consent (nothing is collected until you call this)

```tsx
const [consent, setConsent] = useConsent();
setConsent({ analytics: true, diagnostics: true, replay: false });
```

| Purpose | Enables |
|---|---|
| `analytics` | sessions, screens, taps (no coordinates), scrolls, custom events |
| `diagnostics` | uncaught JS error *types* (no messages or stacks) |
| `replay` | tap coordinates for wireframe replay. Show a visible indicator while it is on (Apple guideline 2.5.14). |

### Navigation

React Navigation:

```tsx
const navigationRef = useNavigationContainerRef();
const tracking = useNavigationTracking(navigationRef);
<NavigationContainer ref={navigationRef} {...tracking}>…</NavigationContainer>
```

Expo Router (in your root `_layout.tsx`):

```tsx
const segments = useSegments();
useScreenTracking(expoRouterScreenId(segments)); // "product/:id", never "product/123"
```

### Taps, scrolls and custom events

```tsx
<TrackedPressable analyticsId="add_to_cart" onPress={addToCart}>…</TrackedPressable>

const scrollHandlers = useScrollTracking('product_list');
<FlatList {...scrollHandlers} data={…} />

const analytics = useAnalytics();
analytics.track('purchase_completed', { item_count: 2, currency: 'INR' });
analytics.reset(); // on logout: new anonymous id + session
```

`props` values may be strings (≤128 chars), numbers, booleans or null, with at most
20 keys. An event that breaks these rules is dropped, not truncated.

## Screen previews (automatic, needs `replay` consent)

With replay consent the SDK reads each screen's own view tree and sends its layout and style:
boxes, colours, corner radii, font sizes, number of text lines and full scroll length. The
dashboard redraws the screen from that and places every tap and scroll on it. No wrapping is
needed, and text, image contents, links and input values are never read.

- Text inputs are always hidden. Wrap anything else you want hidden in `<PrivateView>`.
- Nothing is captured on `sensitiveScreens`.
- Turn it off with `screenTrees: false`.
- Needs the new architecture on Android/iOS. Headers drawn by the platform (native stack title
  bars) are not React views, so they do not appear.

## Wireframe replay (optional, needs `replay` consent)

Wrap each screen in a `LayoutScope` and tag the components you want drawn. The SDK
records only each tagged component's **id, kind, position and size** — never text,
images or pixels — and only while the user has granted replay consent.

```tsx
<LayoutScope screenId="product">            {/* same id your navigation tracking reports */}
  <TrackedView analyticsId="product_image" kind="image" style={styles.hero} />
  <TrackedView analyticsId="product_title" kind="text"><Text>{name}</Text></TrackedView>
  <TrackedPressable analyticsId="add_to_cart" onPress={add}>…</TrackedPressable>  {/* auto: button */}
</LayoutScope>
```

Kinds: `button`, `text`, `image`, `input`, `list`, `card`, `container`, `other`.
For custom host components use `const { ref, onLayout } = useLayoutNode('id', 'card')`.
Keyframes are captured ~300 ms after a screen appears, when tagged components re-layout,
and when a tracked scroll ends; identical keyframes are skipped. Ids must be unique per
screen (e.g. `product_card_3`). Coordinates use page space, so tap dots line up with boxes.

## Sensitive screens

On screens listed in `sensitiveScreens`, taps, scrolls and layout are never recorded. The
screen view and your explicit `track()` calls are still kept, so funnels keep working.

## Coarse location (server-side)

The SDK never reads device location and needs no location permission. If enabled for the
project (Team & privacy → Location detail; default: country + region), the **server** looks up
the request IP in an offline GeoIP database, stores only country/region (optionally city) and
**discards the IP**. Disclose this as “Coarse Location” in app-store privacy labels.

## What is never collected

Screenshots, video, audio, text input, view text, accessibility labels, URLs/params,
advertising IDs or device fingerprints. Identity is a random per-install UUID.
