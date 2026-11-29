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
  readonly onPointerEnter: (event: {
    currentTarget: Element;
    pointerType: string;
  }) => void;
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

/** Hover and focus help for one mark. */
export function useTip() {
  const value = useContext(TipContext);
  if (!value) throw new Error('Tip context is missing');
  return value;
}

export function TipProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const keep = useCallback(() => window.clearTimeout(timer.current), []);
  const hide = useCallback(() => {
    keep();
    setShown(null);
  }, [keep]);
  const leave = useCallback(() => {
    keep();
    timer.current = window.setTimeout(hide, 250);
  }, [hide, keep]);
  const value = useMemo<TipValue>(() => {
    const show = (
      event: { currentTarget: Element },
      content: () => ReactNode,
    ) => {
      keep();
      setShown({ anchor: event.currentTarget, content: content() });
    };
    return {
      hide,
      target: (content) => ({
        onPointerEnter: (event) => {
          if (event.pointerType !== 'touch') show(event, content);
        },
        onPointerDown: hide,
        onPointerLeave: leave,
        onFocus: (event) => show(event, content),
        onBlur: hide,
      }),
    };
  }, [hide, keep, leave]);
  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip || !shown) return;
    const position = () => {
      const box = shown.anchor.getBoundingClientRect(),
        width = tip.offsetWidth,
        above = box.top - tip.offsetHeight - 4;
      tip.style.left = `${Math.min(innerWidth - width - 8, Math.max(8, box.left + box.width / 2 - width / 2))}px`;
      tip.style.top = `${above >= 8 ? above : box.bottom + 4}px`;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      hide();
      // A hovered mark can still show a tip while keyboard focus is in the evidence drawer.
      if (!document.activeElement?.closest('dialog[open]'))
        event.preventDefault();
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (tip.contains(target) || shown.anchor.contains(target)))
        return;
      hide();
    };
    position();
    addEventListener('scroll', position, true);
    addEventListener('resize', position);
    addEventListener('keydown', escape, true);
    addEventListener('pointerdown', outside, true);
    addEventListener('hashchange', hide);
    // Removing a focused or hovered mark does not dispatch blur or pointerleave.
    const observer = new MutationObserver(() => {
      if (!shown.anchor.isConnected) hide();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      removeEventListener('scroll', position, true);
      removeEventListener('resize', position);
      removeEventListener('keydown', escape, true);
      removeEventListener('pointerdown', outside, true);
      removeEventListener('hashchange', hide);
      keep();
    };
  }, [shown, hide, keep]);
  return (
    <TipContext value={value}>
      {children}
      {shown &&
        createPortal(
          <div
            ref={ref}
            className="tip"
            role="tooltip"
            onPointerEnter={keep}
            onPointerLeave={leave}
          >
            {shown.content}
          </div>,
          document.getElementById('main-content')!,
        )}
    </TipContext>
  );
}
