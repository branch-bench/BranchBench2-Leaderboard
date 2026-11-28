import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * The cell whose evidence sidebar is open. Opening moves focus to the sidebar title, Close and Escape return it to
 * the cell that opened the sidebar, and dismiss closes it without moving focus.
 */
export function useCellEvidence<T>(titleId: string) {
  const [selection, setSelection] = useState<T | null>(null);
  const focus = useRef<'title' | 'source' | null>(null);
  const source = useRef<string | null>(null);
  const open = (next: T, opener: HTMLButtonElement) => {
    source.current = opener.id;
    focus.current = 'title';
    setSelection(next);
  };
  const close = useCallback(() => {
    focus.current = 'source';
    setSelection(null);
  }, []);
  const dismiss = useCallback(() => {
    focus.current = null;
    setSelection(null);
  }, []);
  useEvidenceDrawer(selection !== null, close);
  useLayoutEffect(() => {
    const target = focus.current;
    focus.current = null;
    if (target === 'title')
      document.getElementById(titleId)?.focus({ preventScroll: true });
    if (target === 'source' && source.current)
      document.getElementById(source.current)?.focus({ preventScroll: true });
  }, [selection, titleId]);
  return { selection, open, close, dismiss };
}

/** Reserves the evidence drawer's space and handles Escape when the drawer is non-modal. */
export function useEvidenceDrawer(active: boolean, close: () => void) {
  useLayoutEffect(() => {
    if (!active) return;
    document.body.classList.add('has-ev');
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector('dialog:modal')
      ) {
        event.preventDefault();
        close();
      }
    };
    addEventListener('keydown', escape);
    return () => {
      removeEventListener('keydown', escape);
      document.body.classList.remove('has-ev');
    };
  }, [active, close]);
}
