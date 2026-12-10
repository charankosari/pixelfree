import { useConsent } from '@pixelfree/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';

const KEY = 'minishop.consent_answered';

interface Shared {
  on: boolean;
  /** null while loading, so the sheet never flashes for returning users. */
  answered: boolean | null;
  choose(on: boolean): void;
}
const Ctx = createContext<Shared | null>(null);

/**
 * One shared consent state for the whole app. `useConsent()` keeps its state per component,
 * so the first-run sheet and the Profile switch must go through a single instance.
 */
export function ConsentProvider({ children }: { children: ReactNode }) {
  const [consent, setConsent] = useConsent();
  const [answered, setAnswered] = useState<boolean | null>(null);
  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((v) => setAnswered(v === '1'))
      .catch(() => setAnswered(false));
  }, []);
  const choose = (on: boolean) => {
    setConsent({ analytics: on, diagnostics: on, replay: on });
    setAnswered(true);
    void AsyncStorage.setItem(KEY, '1').catch(() => undefined);
  };
  return <Ctx.Provider value={{ on: consent.analytics, answered, choose }}>{children}</Ctx.Provider>;
}

export function useSharedConsent(): Shared {
  const c = useContext(Ctx);
  if (!c) throw new Error('useSharedConsent outside ConsentProvider');
  return c;
}
