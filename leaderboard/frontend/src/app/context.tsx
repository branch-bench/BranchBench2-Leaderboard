import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  type ReactNode,
} from 'react';
import type { Bootstrap, DetailSelection } from '../data/types';
import { initialState, type AppState } from './state';
import { applyHash, routeHash, viewFor } from './routes';

export type StatePatch =
  Partial<AppState> | ((previous: AppState) => Partial<AppState>);
export interface AppContextValue {
  bootstrap: Bootstrap;
  state: AppState;
  update: (patch: StatePatch) => void;
  navigate: (hash: string) => void;
  openDetails: (selection: DetailSelection) => void;
  hash: string;
}
const AppContext = createContext<AppContextValue | null>(null);
export function useApp() {
  const value = useContext(AppContext);
  if (!value) throw new Error('Application context is missing');
  return value;
}
export function AppProvider({
  bootstrap,
  children,
  openDetails,
}: {
  bootstrap: Bootstrap;
  children: ReactNode;
  openDetails: (selection: DetailSelection) => void;
}) {
  const [state, setState] = useState(() =>
    applyHash(initialState(bootstrap), location.hash, bootstrap),
  );
  const [hash, setHash] = useState(location.hash);
  const update = useCallback((patch: StatePatch) => {
    setState((previous) => {
      const next = {
        ...previous,
        ...(typeof patch === 'function' ? patch(previous) : patch),
      };
      return next;
    });
  }, []);
  // URL writes follow committed state, never a render or reducer evaluation.
  useEffect(() => {
    const next = routeHash(state, bootstrap, hash);
    if (next !== location.hash) {
      history.replaceState(null, '', next);
      setHash(next);
    }
  }, [state, bootstrap, hash]);
  useEffect(() => {
    const changed = () => {
      setState((previous) => applyHash(previous, location.hash, bootstrap));
      setHash(location.hash);
      document
        .getElementById('leaderboard-title')
        ?.focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, [bootstrap]);
  const navigate = (next: string) => {
    if (next !== location.hash) location.hash = next;
    else {
      document
        .getElementById('leaderboard-title')
        ?.focus({ preventScroll: true });
      if (viewFor(next) !== 'leaderboard') window.scrollTo({ top: 0 });
    }
  };
  return (
    <AppContext
      value={{
        bootstrap,
        state,
        update,
        navigate,
        openDetails,
        hash,
      }}
    >
      {children}
    </AppContext>
  );
}
