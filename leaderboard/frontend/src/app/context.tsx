import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import type { Bootstrap, DetailSelection } from '../data/types';
import { initialState, type AppState } from './state';
import { applyHash, routeHash, viewFor } from './routes';

export type StatePatch =
  Partial<AppState> | ((previous: AppState) => Partial<AppState>);
function applyPatch(previous: AppState, patch: StatePatch): AppState {
  return {
    ...previous,
    ...(typeof patch === 'function' ? patch(previous) : patch),
  };
}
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
  const [state, dispatch] = useReducer(applyPatch, bootstrap, (bootstrap) =>
    applyHash(initialState(bootstrap), location.hash, bootstrap),
  );
  const [hash, setHash] = useState(location.hash);
  const writeRequested = useRef(false);
  const update = useCallback((patch: StatePatch) => {
    writeRequested.current = true;
    dispatch(patch);
  }, []);
  // URL writes follow committed state, never a render or reducer evaluation.
  useEffect(() => {
    if (!writeRequested.current) return;
    writeRequested.current = false;
    const next = routeHash(state, bootstrap, hash);
    if (next !== location.hash) {
      history.replaceState(null, '', next);
      setHash(next);
    }
  }, [state, bootstrap, hash]);
  useEffect(() => {
    const changed = () => {
      const nextHash = location.hash;
      writeRequested.current = false;
      dispatch((previous) => applyHash(previous, nextHash, bootstrap));
      setHash(nextHash);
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
