import {
  createContext,
  forwardRef,
  type ComponentRef,
  type ForwardRefExoticComponent,
  type Ref,
  type RefAttributes,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Pressable,
  View,
  type LayoutChangeEvent,
  type ViewProps,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableProps,
} from 'react-native';
import type { Consent, LayoutKind } from '@pixelfree/core';
import { Pixelfree, type ReactNativeAnalyticsConfig } from './client';
import { toScreenId } from './screenId';

const Ctx = createContext<Pixelfree | null>(null);
const rootStyle = { flex: 1 } as const;
/** Screen id of the nearest <LayoutScope>. */
const ScopeCtx = createContext<string | null>(null);

/**
 * Marks one screen's content for wireframe replay. `screenId` must match the id your
 * navigation tracking reports (route name, or `expoRouterScreenId(segments)`).
 */
export function LayoutScope({ screenId, children }: { screenId: string; children?: ReactNode }) {
  const id = toScreenId(screenId);
  return <ScopeCtx.Provider value={id}>{children}</ScopeCtx.Provider>;
}

/**
 * Registers a component for layout capture inside the nearest <LayoutScope>.
 * Attach the returned `ref` and `onLayout` to a host view. Only position, size and
 * `kind` are captured — never text or pixels — and only with replay consent.
 */
export function useLayoutNode(analyticsId: string, kind: LayoutKind): { ref: { current: unknown }; onLayout: (e: LayoutChangeEvent) => void } {
  const a = useContext(Ctx);
  const scope = useContext(ScopeCtx);
  const ref = useRef<unknown>(null);
  useEffect(() => {
    if (!a || !scope) return undefined;
    return a.registerLayoutNode(scope, analyticsId, kind, ref);
  }, [a, scope, analyticsId, kind]);
  const onLayout = useCallback(() => a?.requestLayoutCapture(), [a]);
  return { ref, onLayout };
}

function assignRef<T>(target: Ref<T> | undefined, value: T | null): void {
  if (typeof target === 'function') target(value);
  else if (target && typeof target === 'object') (target as { current: T | null }).current = value;
}

export interface TrackedViewProps extends ViewProps {
  analyticsId: string;
  /** What the wireframe should draw. Default `container`. */
  kind?: LayoutKind;
}

export type TrackedViewRef = ComponentRef<typeof View>;

/** A `View` whose box appears in wireframe replay (e.g. a product image or card). */
export const TrackedView: ForwardRefExoticComponent<TrackedViewProps & RefAttributes<TrackedViewRef>> = forwardRef<
  TrackedViewRef,
  TrackedViewProps
>(function TrackedView(
  { analyticsId, kind = 'container', onLayout, ...rest },
  ref,
) {
  const node = useLayoutNode(analyticsId, kind);
  const setRef = useCallback(
    (v: TrackedViewRef | null) => {
      node.ref.current = v;
      assignRef(ref, v);
    },
    [node.ref, ref],
  );
  return (
    <View
      ref={setRef}
      collapsable={false}
      {...rest}
      onLayout={(e) => {
        node.onLayout(e);
        onLayout?.(e);
      }}
    />
  );
});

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
  if (!instance.autocaptureTaps) return <Ctx.Provider value={instance}>{children}</Ctx.Provider>;
  // Plain touch handlers observe taps without joining the responder system,
  // so gestures, scrolling and presses behave exactly as before.
  return (
    <Ctx.Provider value={instance}>
      <View
        style={rootStyle}
        collapsable={false}
        onTouchStart={(e) => instance.onRootTouchStart(e.nativeEvent.pageX, e.nativeEvent.pageY, e.nativeEvent.touches?.length ?? 1)}
        onTouchEnd={(e) => instance.onRootTouchEnd(e.nativeEvent.pageX, e.nativeEvent.pageY)}
        onTouchCancel={() => instance.onRootTouchCancel()}
      >
        {children}
      </View>
    </Ctx.Provider>
  );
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
  { analyticsId, onPress, onPressIn, onLayout, ...rest },
  ref,
) {
  const a = useContext(Ctx);
  // Inside a <LayoutScope>, buttons appear in wireframe replay automatically.
  const node = useLayoutNode(analyticsId, 'button');
  const setRef = useCallback(
    (v: TrackedPressableRef | null) => {
      node.ref.current = v;
      assignRef(ref, v);
    },
    [node.ref, ref],
  );
  const handlePress = useCallback(
    (e: GestureResponderEvent) => {
      a?.tapFromEvent(analyticsId, e);
      onPress?.(e);
    },
    [a, analyticsId, onPress],
  );
  const handlePressIn = useCallback(
    (e: GestureResponderEvent) => {
      a?.markExplicitPress();
      onPressIn?.(e);
    },
    [a, onPressIn],
  );
  return (
    <Pressable
      ref={setRef}
      {...rest}
      onPressIn={handlePressIn}
      onLayout={(e) => {
        node.onLayout(e);
        onLayout?.(e);
      }}
      onPress={handlePress}
    />
  );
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
    // Content moved: take a fresh keyframe so replay shows the scrolled layout.
    a?.requestLayoutCapture(150);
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
