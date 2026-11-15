import type { ReactNode } from 'react';
import { ScrollRegion } from './scroll-region';

/** A labelled evidence table with one header row, in a region that scrolls sideways. */
export function DetailTable({
  label,
  className,
  head,
  children,
}: {
  label: string;
  className: string;
  head: readonly string[];
  children: ReactNode;
}) {
  return (
    <ScrollRegion label={label}>
      <table className={`detail-table ${className}`} aria-label={label}>
        <thead>
          <tr>
            {head.map((name) => (
              <th scope="col" key={name}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </ScrollRegion>
  );
}
