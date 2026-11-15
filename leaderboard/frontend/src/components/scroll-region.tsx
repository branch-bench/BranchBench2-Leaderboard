import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

const saved = new Map<string, { left: number; top: number }>();
let savedGroup: string | null = null;

/**
 * A region that scrolls sideways and becomes focusable only while it overflows.
 *
 * With `remember`, the region keeps its offset when it unmounts and restores it on its next mount. Mounting a region of
 * another group forgets every saved offset. A hidden region reads and keeps a zero offset, so the offset is saved only
 * from a visible region and restored once the region has a visible box again.
 */
export function ScrollRegion({
  label,
  children,
  hint = 'Scroll sideways to see every column.',
  remember,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  remember?: { readonly group: string; readonly key: string };
}) {
  const ref = useRef<HTMLDivElement>(null),
    [overflow, setOverflow] = useState(false),
    group = remember?.group,
    key = remember?.key;
  useLayoutEffect(() => {
    if (!group || !key) return;
    if (savedGroup !== group) {
      saved.clear();
      savedGroup = group;
    }
    const element = ref.current!;
    return () => {
      if (element.clientWidth > 0)
        saved.set(key, { left: element.scrollLeft, top: element.scrollTop });
    };
  }, [group, key]);
  useEffect(() => {
    const element = ref.current!;
    const check = () => {
      const offset = key ? saved.get(key) : undefined;
      if (key && offset && element.clientWidth > 0) {
        element.scrollLeft = offset.left;
        element.scrollTop = offset.top;
        saved.delete(key);
      }
      setOverflow(element.scrollWidth > element.clientWidth);
    };
    const observer = new ResizeObserver(check);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    check();
    return () => observer.disconnect();
  }, [children, key]);
  return (
    <div className="scroll-wrap">
      <div
        ref={ref}
        className="scroll"
        role="region"
        aria-label={label}
        tabIndex={overflow ? 0 : -1}
      >
        {children}
      </div>
      <p className="scroll-hint" hidden={!overflow}>
        {hint}
      </p>
    </div>
  );
}
