import {
  useLayoutEffect,
  useRef,
  type KeyboardEventHandler,
  type ReactNode,
  type Ref,
} from 'react';
import { Icon } from './icon';

/**
 * The evidence of one result, overlaid on the right edge over the comparison it came from without squeezing or
 * shifting the table behind it. Its parts stack in reading order: `EvidenceHead`, `EvidenceReading`, the facts, the
 * record details and `EvidenceSource`.
 */
export function EvidenceDrawer({
  titleId,
  onClose,
  onKeyDown,
  micro = false,
  contentRef,
  children,
}: {
  /** The id of the title that `EvidenceHead` prints, which names the drawer. */
  titleId: string;
  onClose: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLDialogElement>;
  micro?: boolean;
  /** The box around the drawer's parts, for a caller that animates a change of subject. */
  contentRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  const notified = useRef(false);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  const notifyClose = () => {
    if (notified.current) return;
    notified.current = true;
    closeRef.current();
  };
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    if ('closedBy' in HTMLDialogElement.prototype) return;
    // Light-dismiss fallback for browsers without <dialog closedby="any"> (such as Safari).
    // Check both press and release outside so dragging a text selection onto the backdrop does not dismiss.
    const outside = (event: PointerEvent) => {
      const box = dialog.getBoundingClientRect();
      return (
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      );
    };
    let pressedOutside = false;
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = outside(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && outside(event)) notifyClose();
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={micro ? 'ev-drawer micro-evidence' : 'ev-drawer'}
      closedby="any"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        if (event.cancelable) event.preventDefault();
        notifyClose();
      }}
      onClose={notifyClose}
    >
      <div className="pair-box">
        <div className="pair-in" ref={contentRef}>
          {children}
        </div>
      </div>
    </dialog>
  );
}

/** The top of the drawer: Close, then the system as the title over what was measured. */
export function EvidenceHead({
  titleId,
  title,
  lead,
  onClose,
  children,
}: {
  titleId: string;
  title: string;
  /** A control opposite Close, such as the stepper through a ranking. */
  lead?: ReactNode;
  onClose: () => void;
  /** The line under the title that names what was measured. */
  children: ReactNode;
}) {
  return (
    <>
      <div className="p-top">
        {lead ?? <span />}
        <button type="button" className="close" onClick={onClose}>
          <Icon kind="close" />
          Close
        </button>
      </div>
      <div className="ev-name">
        <h2 id={titleId} tabIndex={-1}>
          {title}
        </h2>
        <p>{children}</p>
      </div>
    </>
  );
}

/** The headline result: the reading itself, then what it stands for, then how to read it. */
export function EvidenceReading({
  children,
  summary,
  note,
}: {
  /** The reading: a `ReadingValue`, or the outcome that stands in its place. */
  children: ReactNode;
  /** What the reading stands for. An undefined summary prints no line. */
  summary?: ReactNode;
  /** How the reading was taken. An undefined note prints no line. */
  note?: ReactNode;
}) {
  return (
    <div className="reading">
      <span className="v">{children}</span>
      {summary !== undefined && <span className="r">{summary}</span>}
      {note !== undefined && <span className="n">{note}</span>}
    </div>
  );
}

/** A measured figure with its unit. */
export function ReadingValue({ value, unit }: { value: string; unit: string }) {
  return (
    <>
      {value}
      <span className="unit">{unit}</span>
    </>
  );
}

/** The link to the raw record that the evidence was read from. */
export function EvidenceSource({
  href,
  children,
}: {
  href: string;
  children: string;
}) {
  return (
    <div className="ev-source">
      <a className="link" href={href} target="_blank" rel="noopener">
        {children}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </div>
  );
}
