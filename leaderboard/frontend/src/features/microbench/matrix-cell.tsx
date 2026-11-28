import { clsx } from 'clsx';
import type { ReactNode } from 'react';

/** The control inside a recorded tile of a Microbenchmark heatmap. It opens the cell's evidence. */
export function MatrixCell({
  id,
  fastest,
  selected,
  onOpen,
  children,
}: {
  /** Takes focus back when the evidence closes. */
  id: string;
  fastest: boolean;
  selected: boolean;
  onOpen: (opener: HTMLButtonElement) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      id={id}
      className={clsx('micro-cell', fastest && 'fast', selected && 'sel')}
      aria-expanded={selected || undefined}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      {children}
    </button>
  );
}

/** The head of one system column: the system over what tells its run apart. */
export function SystemHead({
  system,
  children,
}: {
  system: string;
  children: ReactNode;
}) {
  return (
    <>
      <span>{system}</span>
      <small>{children}</small>
    </>
  );
}
