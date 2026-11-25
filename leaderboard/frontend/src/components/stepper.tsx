import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Icon } from './icon';

/** Previous and next through a sequence; focus stays on an arrow, moving to the other one at either end. */
export function Stepper({
  position,
  total,
  label,
  onStep,
}: {
  position: number;
  total: number;
  label: string;
  onStep: (direction: 1 | -1) => void;
}) {
  const prev = useRef<HTMLButtonElement>(null),
    next = useRef<HTMLButtonElement>(null),
    last = useRef<1 | -1 | 0>(0);
  useLayoutEffect(() => {
    if (last.current === -1 && position <= 1) next.current?.focus();
    if (last.current === 1 && position >= total) prev.current?.focus();
    last.current = 0;
  }, [position, total]);
  const step = (direction: 1 | -1) => {
    last.current = direction;
    onStep(direction);
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    step(event.key === 'ArrowRight' ? 1 : -1);
  };
  return (
    <div
      className="stepper"
      role="group"
      aria-label={label}
      onKeyDown={keyDown}
    >
      <button
        ref={prev}
        type="button"
        className="icon-btn"
        data-step="-1"
        aria-label={`Previous ${label.toLowerCase()}`}
        disabled={position <= 1}
        onClick={() => step(-1)}
      >
        <Icon kind="prev" />
      </button>
      <span className="pos" aria-live="polite">
        {position} of {total}
      </span>
      <button
        ref={next}
        type="button"
        className="icon-btn"
        data-step="1"
        aria-label={`Next ${label.toLowerCase()}`}
        disabled={position >= total}
        onClick={() => step(1)}
      >
        <Icon kind="next" />
      </button>
    </div>
  );
}
