import { clsx } from 'clsx';
import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';

/** A disclosure menu. One chip opens at a time; a click outside or Escape closes it. */
export function Chip({
  id,
  summary,
  children,
  className,
  ...props
}: {
  id?: string;
  summary: ReactNode;
  children: ReactNode;
  className?: string;
} & HTMLAttributes<HTMLDetailsElement>) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const element = ref.current!;
    const click = (event: MouseEvent) => {
      if (event.target instanceof Node && !element.contains(event.target))
        element.open = false;
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && element.open) {
        element.open = false;
        element.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('click', click);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('click', click);
      document.removeEventListener('keydown', key);
    };
  }, []);
  return (
    <details
      ref={ref}
      id={id}
      className={clsx('chip', className)}
      {...props}
      onToggle={() => {
        const element = ref.current!,
          menu = element.querySelector<HTMLElement>('.chip-menu');
        if (element.open && menu) {
          document
            .querySelectorAll<HTMLDetailsElement>('.chip[open]')
            .forEach((other) => {
              if (other !== element) other.open = false;
            });
          const left = element.getBoundingClientRect().left,
            width = menu.getBoundingClientRect().width;
          menu.style.setProperty(
            '--menu-left',
            `${Math.max(16 - left, Math.min(0, innerWidth - 16 - left - width))}px`,
          );
        }
      }}
    >
      <summary>{summary}</summary>
      {children}
    </details>
  );
}
