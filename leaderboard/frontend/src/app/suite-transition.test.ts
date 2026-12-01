import { afterEach, describe, expect, it, vi } from 'vitest';
import { suiteDirection, transitionSuite } from './suite-transition';

type StubTransition = {
  readonly finished: Promise<void>;
  readonly resolve: () => void;
};

function stubTransition(): StubTransition {
  let resolve!: () => void;
  const finished = new Promise<void>((res) => {
    resolve = res;
  });
  return { finished, resolve };
}

describe('suiteDirection', () => {
  it('maps macro -> micro forward and micro -> macro backward', () => {
    expect(suiteDirection('macro', 'micro')).toBe('suite-forward');
    expect(suiteDirection('micro', 'macro')).toBe('suite-backward');
  });
});

describe('transitionSuite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('runs update immediately when switching to the already active suite', () => {
    const update = vi.fn();
    const afterUpdate = vi.fn();
    const startViewTransition = vi.fn();
    vi.stubGlobal('document', {
      documentElement: { dataset: {} },
      startViewTransition,
    });

    transitionSuite('macro', 'macro', update, afterUpdate);

    expect(startViewTransition).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(afterUpdate).toHaveBeenCalledTimes(1);
  });

  it('falls back to an immediate update when reduced motion is preferred', () => {
    const update = vi.fn();
    const afterUpdate = vi.fn();
    const startViewTransition = vi.fn();
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: true })),
    });
    vi.stubGlobal('CSS', { supports: vi.fn(() => true) });
    vi.stubGlobal('document', {
      documentElement: { dataset: {} },
      startViewTransition,
    });

    transitionSuite('macro', 'micro', update, afterUpdate);

    expect(startViewTransition).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(afterUpdate).toHaveBeenCalledTimes(1);
  });

  it('falls back to an immediate update when directional view transitions are unsupported', () => {
    const update = vi.fn();
    const afterUpdate = vi.fn();
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: false })),
    });
    vi.stubGlobal('CSS', { supports: vi.fn(() => false) });
    vi.stubGlobal('document', {
      documentElement: { dataset: {} },
      startViewTransition: vi.fn(),
    });

    transitionSuite('macro', 'micro', update, afterUpdate);

    expect(update).toHaveBeenCalledTimes(1);
    expect(afterUpdate).toHaveBeenCalledTimes(1);
  });

  it('passes directional types, sets and cleans data-suite-transition, and survives rapid interruption', async () => {
    const dataset: Record<string, string | undefined> = {};
    const first = stubTransition();
    const second = stubTransition();
    const transitions = [first, second];
    const calls: StartViewTransitionOptions[] = [];

    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: false })),
    });
    vi.stubGlobal('CSS', { supports: vi.fn(() => true) });
    vi.stubGlobal('document', {
      documentElement: { dataset },
      startViewTransition: vi.fn((options: StartViewTransitionOptions) => {
        calls.push(options);
        options.update?.();
        return transitions.shift()!;
      }),
    });

    const firstUpdate = vi.fn();
    const firstFocus = vi.fn();
    transitionSuite('macro', 'micro', firstUpdate, firstFocus);

    expect(calls[0]?.types).toEqual(['suite-forward']);
    expect(dataset.suiteTransition).toBe('suite-forward');
    expect(firstUpdate).toHaveBeenCalledTimes(1);
    expect(firstFocus).toHaveBeenCalledTimes(1);

    // Interrupt with an immediate switch back before the first transition finishes.
    const secondUpdate = vi.fn();
    const secondFocus = vi.fn();
    transitionSuite('micro', 'macro', secondUpdate, secondFocus);

    expect(calls[1]?.types).toEqual(['suite-backward']);
    expect(dataset.suiteTransition).toBe('suite-backward');

    // Resolving the superseded first transition must not strip the active second transition's state.
    first.resolve();
    await first.finished;
    await Promise.resolve();
    expect(dataset.suiteTransition).toBe('suite-backward');

    // Resolving the active transition removes the temporary attribute cleanly.
    second.resolve();
    await second.finished;
    await Promise.resolve();
    expect(dataset.suiteTransition).toBeUndefined();
  });
});
