# @app-analytics/react-native

Privacy-first, **screenshot-free** analytics for React Native and Expo. The SDK records
navigation, taps and scrolls as small semantic events. It never captures screenshots,
video, audio or typed text.

## Install

```bash
npm install @app-analytics/react-native @react-native-async-storage/async-storage
# Expo: npx expo install @react-native-async-storage/async-storage
```

The SDK is pure JS and works in Expo Go.

## Setup

```tsx
import { AnalyticsProvider } from '@app-analytics/react-native';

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

## Sensitive screens

On screens listed in `sensitiveScreens`, taps and scrolls are never recorded. The
screen view and your explicit `track()` calls are still kept, so funnels keep working.

## What is never collected

Screenshots, video, audio, text input, view text, accessibility labels, URLs/params,
advertising IDs or device fingerprints. Identity is a random per-install UUID.
