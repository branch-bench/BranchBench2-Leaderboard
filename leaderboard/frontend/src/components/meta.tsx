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

const WIDE_FACT_CHARS = 56;

/** Labelled facts. A fact without a value is left out. Long text values span the full grid width. */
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
        .map(([label, value]) => {
          const wide =
            typeof value === 'string' && value.length > WIDE_FACT_CHARS;
          return (
            <div key={label} className={wide ? 'fact-wide' : undefined}>
              <dt>{label}</dt>
              <dd>{typeof value === 'boolean' ? String(value) : value}</dd>
            </div>
          );
        })}
    </dl>
  );
}
