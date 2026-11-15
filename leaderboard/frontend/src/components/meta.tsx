import type { ReactNode } from 'react';

/** Comma-separated parts that each keep their words on one line. Empty parts are left out. */
export function Parts({
  items,
}: {
  items: readonly (string | null | undefined | false)[];
}) {
  return (
    <>
      {items.filter(Boolean).map((item, index) => (
        <span key={`${index}-${item}`} className="nowrap">
          {index ? ', ' : ''}
          {item}
        </span>
      ))}
    </>
  );
}

/** Labelled facts. A fact without a value is left out. */
export function MetaGrid({
  items,
  className = 'meta-grid',
}: {
  items: readonly (readonly [string, ReactNode])[];
  className?: string;
}) {
  return (
    <dl className={className}>
      {items
        .filter(
          ([, value]) => value !== null && value !== undefined && value !== '',
        )
        .map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{typeof value === 'boolean' ? String(value) : value}</dd>
          </div>
        ))}
    </dl>
  );
}
