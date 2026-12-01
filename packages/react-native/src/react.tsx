import {
  createContext,
  forwardRef,
  type ComponentRef,
  type ForwardRefExoticComponent,
  type RefAttributes, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Pressable,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableProps,
} from 'react-native';
import type { Consent } from '@pixelfree/core';
import { Pixelfree, type ReactNativeAnalyticsConfig } from './client';

const Ctx = createContext<Pixelfree | null>(null);

export interface AnalyticsProviderProps {
  /** Read once on mount. */
  config?: ReactNativeAnalyticsConfig;
  /** Or pass a client you created yourself (e.g. to use it outside React). */
  client?: Pixelfree;
  children?: ReactNode;
}

export function AnalyticsProvider({ config, client, children }: AnalyticsProviderProps) {
  const [instance] = useState<Pixelfree>(() => {
    if (client) return client;
    if (!config) throw new Error('AnalyticsProvider needs `config` or `client`');
    return new Pixelfree(config);
  });
  useEffect(() => {
    // Only destroy instances we created.
    return client ? undefined : () => instance.destroy();
  }, [client, instance]);
  return <Ctx.Provider value={instance}>{children}</Ctx.Provider>;
}

export function useAnalytics(): Pixelfree {
  const a = useContext(Ctx);
  if (!a) throw new Error('useAnalytics must be used inside <AnalyticsProvider>');
  return a;
}

/** Current consent + setter, for building your consent screen. */
export function useConsent(): [Consent, (c: Consent) => void] {
  const a = useAnalytics();
  const [consent, set] = useState<Consent>(() => a.getConsent());
  useEffect(() => {
    let alive = true;
    void a.ready.then(() => alive && set(a.getConsent()));
    return () => {
      alive = false;
    };
  }, [a]);
  const update = useCallback(
    (c: Consent) => {
      a.setConsent(c);
      set(a.getConsent());
    },
    [a],
  );
  return [consent, update];
}

interface NavigationRefLike {
  getCurrentRoute(): { name: string } | undefined;
}

/**
 * React Navigation adapter. Spread the result on `<NavigationContainer>`:
 * ```tsx
 * const navigationRef = useNavigationContainerRef();
 * const tracking = useNavigationTracking(navigationRef);
 * <NavigationContainer ref={navigationRef} {...tracking}>
 * ```
 */
export function useNavigationTracking(
  navigationRef: NavigationRefLike,
  opts?: { screenName?: (route: { name: string }) => string | undefined },
): { onReady: () => void; onStateChange: () => void } {
  const a = useAnalytics();
  const nameFn = opts?.screenName;
  const track = useCallback(() => {
    const route = navigationRef.getCurrentRoute();
    if (!route) return;
    const name = nameFn ? nameFn(route) : route.name;
    if (name) a.screen(name);
  }, [a, navigationRef, nameFn]);
  return useMemo(() => ({ onReady: track, onStateChange: track }), [track]);
}

/**
 * Generic screen tracking for any router (Expo Router, custom navigators):
 * ```tsx
 * const segments = useSegments();
 * useScreenTracking(expoRouterScreenId(segments));
 * ```
 */
export function useScreenTracking(screenId: string | null | undefined, opts?: { layoutId?: string }): void {
  const a = useAnalytics();
  const layoutId = opts?.layoutId;
  useEffect(() => {
    if (screenId) a.screen(screenId, layoutId ? { layoutId } : undefined);
  }, [a, screenId, layoutId]);
}

export interface TrackedPressableProps extends PressableProps {
  /** Stable, non-personal id, e.g. `"add_to_cart"`. */
  analyticsId: string;
}

/** Drop-in `Pressable` that records a `tap` before calling your `onPress`. Behaviour is otherwise unchanged. */
export type TrackedPressableRef = ComponentRef<typeof Pressable>;

export const TrackedPressable: ForwardRefExoticComponent<TrackedPressableProps & RefAttributes<TrackedPressableRef>> = forwardRef<
  TrackedPressableRef,
  TrackedPressableProps
>(function TrackedPressable(
  { analyticsId, onPress, ...rest },
  ref,
) {
  const a = useContext(Ctx);
  const handlePress = useCallback(
    (e: GestureResponderEvent) => {
      a?.tapFromEvent(analyticsId, e);
      onPress?.(e);
    },
    [a, analyticsId, onPress],
  );
  return <Pressable ref={ref} {...rest} onPress={handlePress} />;
});

type ScrollEvt = NativeSyntheticEvent<NativeScrollEvent>;

export interface ScrollTrackingHandlers {
  onScroll: (e: ScrollEvt) => void;
  onScrollBeginDrag: (e: ScrollEvt) => void;
  onScrollEndDrag: (e: ScrollEvt) => void;
  onMomentumScrollBegin: (e: ScrollEvt) => void;
  onMomentumScrollEnd: (e: ScrollEvt) => void;
  scrollEventThrottle: number;
}

/**
 * Coalesces one scroll gesture (drag + momentum) into a single `scroll_summary`.
 * Spread onto a ScrollView / FlatList. If you also need `onScroll`, call
 * `handlers.onScroll(e)` from your own handler.
 */
export function useScrollTracking(targetId: string): ScrollTrackingHandlers {
  const a = useContext(Ctx);
  const st = useRef({ active: false, start: 0, maxY: 0, endTimer: null as ReturnType<typeof setTimeout> | null });

  const finish = useCallback(() => {
    const s = st.current;
    if (!s.active) return;
    s.active = false;
    a?.scroll(targetId, Math.max(0, s.maxY), Date.now() - s.start);
  }, [a, targetId]);

  useEffect(
    () => () => {
      if (st.current.endTimer) clearTimeout(st.current.endTimer);
    },
    [],
  );

  return useMemo<ScrollTrackingHandlers>(() => {
    const cancelEnd = () => {
      if (st.current.endTimer) clearTimeout(st.current.endTimer);
      st.current.endTimer = null;
    };
    const seen = (e: ScrollEvt) => {
      const y = e?.nativeEvent?.contentOffset?.y;
      if (typeof y === 'number' && y > st.current.maxY) st.current.maxY = y;
    };
    return {
      scrollEventThrottle: 100,
      onScroll: seen,
      onScrollBeginDrag: (e) => {
        cancelEnd();
        if (!st.current.active) {
          st.current.active = true;
          st.current.start = Date.now();
          st.current.maxY = 0;
        }
        seen(e);
      },
      onScrollEndDrag: (e) => {
        seen(e);
        cancelEnd();
        // Momentum may follow; finish only if it doesn't start shortly.
        st.current.endTimer = setTimeout(finish, 250);
      },
      onMomentumScrollBegin: () => cancelEnd(),
      onMomentumScrollEnd: (e) => {
        seen(e);
        cancelEnd();
        finish();
      },
    };
  }, [finish]);
}
