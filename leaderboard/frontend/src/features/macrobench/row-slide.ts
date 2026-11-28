import { useEffect, useLayoutEffect, useRef } from 'react';

const SLIDE_MS = 240;

const rowsOf = (body: HTMLTableSectionElement | undefined) => [
  ...(body?.querySelectorAll<HTMLTableRowElement>('tr[data-id]') ?? []),
];

/**
 * Slides the rows of a table to their new places when its order changes. Attach the returned ref to the table. Each
 * row needs a stable `data-id`. `order` names the sort, and `rowIds` changes whenever the set of rows does.
 */
export function useRowSlide(order: string, rowIds: string) {
  const table = useRef<HTMLTableElement>(null),
    tops = useRef(new Map<string, number>()),
    last = useRef(order);
  // The row slide needs each row's place before a sort; read them only when the order or the rows change.
  useLayoutEffect(() => {
    const reorder = last.current !== order,
      still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    last.current = order;
    const next = new Map<string, number>();
    for (const tr of rowsOf(table.current?.tBodies[0])) {
      const id = tr.dataset.id ?? '',
        before = tops.current.get(id);
      next.set(id, tr.offsetTop);
      if (reorder && !still && before !== undefined && before !== tr.offsetTop)
        tr.animate(
          [
            { transform: `translateY(${before - tr.offsetTop}px)` },
            { transform: 'none' },
          ],
          { duration: SLIDE_MS, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        );
    }
    tops.current = next;
  }, [rowIds, order]);
  // A reflow, such as a resize or a wrapped name, moves rows without a sort; keep the stored places current.
  useEffect(() => {
    const body = table.current?.tBodies[0];
    if (!body) return;
    const observer = new ResizeObserver(() => {
      tops.current = new Map(
        rowsOf(body).map((tr) => [tr.dataset.id ?? '', tr.offsetTop]),
      );
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  return table;
}
