import { flushSync } from 'react-dom';
import type { SuiteName } from './state';

export type SuiteDirection = 'suite-forward' | 'suite-backward';

let activeTransition: ViewTransition | null = null;

/** Direction between the left Macrobenchmark tab and right Microbenchmark tab. */
export const suiteDirection = (
  from: SuiteName,
  to: SuiteName,
): SuiteDirection =>
  from === 'macro' && to === 'micro' ? 'suite-forward' : 'suite-backward';

const supportsDirectionalViewTransition = () =>
  typeof document !== 'undefined' &&
  typeof document.startViewTransition === 'function' &&
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('selector(:active-view-transition-type(suite-forward))');

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Transitions between Macrobenchmark and Microbenchmark using directional View Transitions
 * when supported and motion is permitted, falling back to an immediate DOM update otherwise.
 */
export function transitionSuite(
  from: SuiteName,
  to: SuiteName,
  update: () => void,
  afterUpdate?: () => void,
): void {
  if (from === to) {
    update();
    afterUpdate?.();
    return;
  }
  const direction = suiteDirection(from, to);
  if (prefersReducedMotion() || !supportsDirectionalViewTransition()) {
    update();
    afterUpdate?.();
    return;
  }
  const root = document.documentElement;
  root.dataset.suiteTransition = direction;
  const transition = document.startViewTransition({
    update: () => {
      flushSync(update);
      afterUpdate?.();
    },
    types: [direction],
  });
  activeTransition = transition;
  void transition.finished.finally(() => {
    if (activeTransition === transition) {
      activeTransition = null;
      delete root.dataset.suiteTransition;
    }
  });
}
