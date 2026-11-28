import type { ReactNode } from 'react';

/** Supporting detail that stays closed until the reader asks for it. */
export function Disclosure({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <details className="inline-more">
      <summary>{title}</summary>
      {children}
    </details>
  );
}
