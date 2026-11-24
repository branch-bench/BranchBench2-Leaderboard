import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

interface TipTarget {
  readonly onPointerEnter: (event: { currentTarget: Element }) => void;
  readonly onPointerDown: () => void;
  readonly onPointerLeave: () => void;
  readonly onFocus: (event: { currentTarget: Element }) => void;
  readonly onBlur: () => void;
}
interface TipValue {
  readonly hide: () => void;
  /** Event props that show the content above an element while it is pointed at or focused. */
  readonly target: (content: () => ReactNode) => TipTarget;
}
interface Shown {
  readonly anchor: Element;
  readonly content: ReactNode;
}
const TipContext = createContext<TipValue | null>(null);

/** Hover and focus help for one mark: the tip sits above its anchor and never takes the pointer. */
export function useTip() {
  const value = useContext(TipContext);
  if (!value) throw new Error('Tip context is missing');
  return value;
}

export function TipProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const hide = useCallback(() => setShown(null), []);
  const value = useMemo<TipValue>(() => {
    const show = (
      event: { currentTarget: Element },
      content: () => ReactNode,
    ) => setShown({ anchor: event.currentTarget, content: content() });
    return {
      hide,
      target: (content) => ({
        onPointerEnter: (event) => show(event, content),
        onPointerDown: hide,
        onPointerLeave: hide,
        onFocus: (event) => show(event, content),
        onBlur: hide,
      }),
    };
  }, [hide]);
  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip || !shown) return;
    const box = shown.anchor.getBoundingClientRect(),
      width = tip.offsetWidth;
    tip.style.left = `${Math.min(innerWidth - width - 8, Math.max(8, box.left + box.width / 2 - width / 2)) + scrollX}px`;
    tip.style.top = `${box.top + scrollY - tip.offsetHeight - 8}px`;
    // Removing a focused or hovered mark does not dispatch blur or pointerleave.
    const observer = new MutationObserver(() => {
      if (!shown.anchor.isConnected) hide();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [shown, hide]);
  return (
    <TipContext value={value}>
      {children}
      {shown &&
        createPortal(
          <div ref={ref} className="tip" role="tooltip">
            {shown.content}
          </div>,
          document.body,
        )}
    </TipContext>
  );
}
