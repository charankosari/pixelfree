import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { byId } from './products';

const KEY = 'market.state';

interface State {
  cart: Record<string, number>;
  wishlist: string[];
  /** Number of items of each order, newest first. */
  orders: number[];
}
const EMPTY: State = { cart: {}, wishlist: [], orders: [] };

interface Store extends State {
  count: number;
  total: number;
  add(id: string): void;
  setQty(id: string, qty: number): void;
  toggleWish(id: string): void;
  placeOrder(): void;
}

const Ctx = createContext<Store | null>(null);

/** Cart, wishlist and order count, kept on the device. */
export function StoreProvider({ children }: { children: ReactNode }) {
  const [s, set] = useState<State | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((v) => set(v ? { ...EMPTY, ...(JSON.parse(v) as State) } : EMPTY))
      .catch(() => set(EMPTY));
  }, []);
  useEffect(() => {
    if (s) void AsyncStorage.setItem(KEY, JSON.stringify(s)).catch(() => undefined);
  }, [s]);

  const store = useMemo<Store | null>(() => {
    if (!s) return null;
    const update = (f: (p: State) => State) => set((p) => f(p ?? EMPTY));
    const lines = Object.entries(s.cart);
    return {
      ...s,
      count: lines.reduce((n, [, q]) => n + q, 0),
      total: lines.reduce((n, [id, q]) => n + (byId(id)?.price ?? 0) * q, 0),
      add: (id) => update((p) => ({ ...p, cart: { ...p.cart, [id]: (p.cart[id] ?? 0) + 1 } })),
      setQty: (id, qty) =>
        update((p) => {
          const cart = { ...p.cart };
          if (qty <= 0) delete cart[id];
          else cart[id] = qty;
          return { ...p, cart };
        }),
      toggleWish: (id) =>
        update((p) => ({ ...p, wishlist: p.wishlist.includes(id) ? p.wishlist.filter((w) => w !== id) : [...p.wishlist, id] })),
      placeOrder: () => update((p) => ({ ...p, cart: {}, orders: [Object.values(p.cart).reduce((n, q) => n + q, 0), ...p.orders] })),
    };
  }, [s]);

  return store ? <Ctx.Provider value={store}>{children}</Ctx.Provider> : null;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore outside StoreProvider');
  return s;
}
