import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { orderBy, rowKey, type Pick, type Stats } from './board';
import type { MacroRecord, WorkflowKey } from './types';

/** Cross-fades the panel when its subject changes. The elements stay, so focus stays on the arrow that was pressed. */
export function useCrossfade(subject: string) {
  const ref = useRef<HTMLDivElement>(null),
    first = useRef(true);
  useLayoutEffect(() => {
    const element = ref.current;
    if (first.current) {
      first.current = false;
      return;
    }
    if (!element || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return;
    element.animate(
      [
        { opacity: 0.5, filter: 'blur(2px)' },
        { opacity: 1, filter: 'blur(0px)' },
      ],
      { duration: 180, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
  }, [subject]);
  return ref;
}

/** Keeps the opened cell beside the pinned rank and system columns, then on screen. */
function reveal(element: HTMLElement | null) {
  const scroller = element?.closest<HTMLElement>('.scroll');
  if (element && scroller && scroller.scrollWidth > scroller.clientWidth) {
    const pinned = [
        ...scroller.querySelectorAll<HTMLElement>(
          'thead th.rank, thead th.sys',
        ),
      ].reduce((sum, th) => sum + th.offsetWidth, 0),
      cell = element.getBoundingClientRect(),
      box = scroller.getBoundingClientRect();
    if (cell.left < box.left + pinned || cell.right > box.right)
      scroller.scrollLeft += cell.left - (box.left + pinned) - 8;
  }
  element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/**
 * The result open in the paired panel. Opening moves focus to the panel title, Close and Escape return it to the
 * control that opened the result, and stepping walks the open workflow's ranking.
 */
export function useResult({
  rows,
  stats,
  sourceId,
}: {
  rows: readonly MacroRecord[];
  stats: Readonly<Record<WorkflowKey, Stats>>;
  /** The id of the control that stands for a result, which takes focus back when the panel closes. */
  sourceId: (row: MacroRecord, key: WorkflowKey) => string;
}) {
  const [pick, setPick] = useState<Pick | null>(null),
    focus = useRef<'title' | 'source' | null>(null),
    source = useRef<string | null>(null);
  const row = pick ? (rows.find((r) => rowKey(r) === pick.id) ?? null) : null,
    current = row && pick ? pick : null,
    sequence = current ? orderBy(rows, stats[current.key]) : [];
  const open = (next: MacroRecord, key: WorkflowKey, opener?: HTMLElement) => {
    source.current = opener?.id || sourceId(next, key);
    focus.current = 'title';
    setPick({ id: rowKey(next), key });
  };
  const close = useCallback(() => {
    focus.current = 'source';
    setPick(null);
  }, []);
  /** Closes without moving focus, for a control that replaces the panel's subject. */
  const dismiss = () => {
    focus.current = null;
    setPick(null);
  };
  const step = (direction: 1 | -1) => {
    if (!current || !row) return;
    const next = sequence[sequence.indexOf(row) + direction];
    if (!next) return;
    source.current = sourceId(next, current.key);
    setPick({ id: rowKey(next), key: current.key });
  };
  useLayoutEffect(() => {
    const target = focus.current;
    focus.current = null;
    if (target === 'title') {
      const title = document.getElementById('p-title');
      // Reveal the title, not the whole inspector. A visible selection should not scroll the table.
      title?.scrollIntoView({ block: 'nearest' });
      title?.focus({ preventScroll: true });
    }
    if (target === 'source' && source.current)
      document.getElementById(source.current)?.focus({ preventScroll: true });
    if (current && row)
      reveal(document.getElementById(sourceId(row, current.key)));
  }, [current, row, sourceId]);
  const active = current !== null;
  useEffect(() => {
    document.body.classList.toggle('has-ev', active);
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      // An open dialog takes Escape first; the panel closes on the next press.
      if (event.key === 'Escape' && !document.querySelector('dialog[open]'))
        close();
    };
    addEventListener('keydown', escape);
    return () => {
      removeEventListener('keydown', escape);
      document.body.classList.remove('has-ev');
    };
  }, [active, close]);
  return { pick: current, row, sequence, open, close, dismiss, step };
}
export type Result = ReturnType<typeof useResult>;
