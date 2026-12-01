import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Bootstrap, Evidence } from '../data/types';
import { applyHash, routeHash, viewFor } from './routes';
import {
  appReducer,
  initialState,
  type AppAction,
  type AppState,
} from './state';

export interface AppContextValue {
  readonly bootstrap: Bootstrap;
  readonly state: AppState;
  /** The location hash, which names the view. */
  readonly hash: string;
  /** Applies a reader's change and writes its URL once React commits it. */
  readonly dispatch: (action: AppAction) => void;
  readonly navigate: (hash: string) => void;
  readonly openEvidence: (evidence: Evidence) => void;
}
const AppContext = createContext<AppContextValue | null>(null);
export function useApp() {
  const value = useContext(AppContext);
  if (!value) throw new Error('Application context is missing');
  return value;
}

const focusTitle = () =>
  document.getElementById('leaderboard-title')?.focus({ preventScroll: true });

export function AppProvider({
  bootstrap,
  children,
  openEvidence,
}: {
  bootstrap: Bootstrap;
  children: ReactNode;
  openEvidence: (evidence: Evidence) => void;
}) {
  const reducer = useMemo(() => appReducer(bootstrap), [bootstrap]);
  const [state, apply] = useReducer(reducer, bootstrap, (bootstrap) =>
    applyHash(initialState(bootstrap), location.hash, bootstrap),
  );
  const [hash, setHash] = useState(location.hash);
  const writeRequested = useRef(false),
    titleRequested = useRef(false);
  const dispatch = useCallback((action: AppAction) => {
    writeRequested.current = true;
    apply(action);
  }, []);
  // Write the committed selection before paint. A hash-only render must not
  // consume the next selection's pending URL update.
  useLayoutEffect(() => {
    if (!writeRequested.current) return;
    writeRequested.current = false;
    const next = routeHash(state, bootstrap, location.hash);
    if (next !== location.hash) {
      history.replaceState(null, '', next);
      setHash(next);
    }
  }, [state, bootstrap]);
  useEffect(() => {
    const changed = () => {
      const next = location.hash;
      writeRequested.current = false;
      if (next) apply({ type: 'route', hash: next });
      else apply({ type: 'home' });
      setHash(next);
      titleRequested.current = true;
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  // A route change focuses the new page's heading once React has rendered it.
  useLayoutEffect(() => {
    if (!titleRequested.current) return;
    titleRequested.current = false;
    focusTitle();
  }, [hash]);
  /** Follows a link; a link to the page already shown refocuses its heading instead. */
  const navigate = useCallback((next: string) => {
    if (next !== location.hash) location.hash = next;
    else {
      focusTitle();
      if (viewFor(next) !== 'leaderboard') window.scrollTo({ top: 0 });
    }
  }, []);
  const value = useMemo(
    () => ({
      bootstrap,
      state,
      hash,
      dispatch,
      navigate,
      openEvidence,
    }),
    [bootstrap, state, hash, dispatch, navigate, openEvidence],
  );
  return <AppContext value={value}>{children}</AppContext>;
}
