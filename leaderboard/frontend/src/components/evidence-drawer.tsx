import {
  useLayoutEffect,
  useRef,
  type KeyboardEventHandler,
  type ReactNode,
} from 'react';

/** Small screens need a modal because the evidence drawer covers the comparison. */
export function EvidenceDrawer({
  titleId,
  onClose,
  onKeyDown,
  micro = false,
  children,
}: {
  titleId: string;
  onClose: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLDialogElement>;
  micro?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const narrow = matchMedia('(max-width: 760px)');
    const show = () => {
      const focused = document.activeElement;
      if (dialog.open) dialog.close();
      if (narrow.matches) dialog.showModal();
      else dialog.show();
      if (focused instanceof HTMLElement && dialog.contains(focused))
        focused.focus({ preventScroll: true });
    };
    show();
    narrow.addEventListener('change', show);
    return () => narrow.removeEventListener('change', show);
  }, []);
  return (
    <dialog
      ref={ref}
      className={micro ? 'pair ev micro-evidence' : 'pair ev'}
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}
