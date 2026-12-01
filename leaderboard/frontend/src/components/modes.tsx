import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** A choice between two or more views. An underline or segmented thumb slides smoothly to the pressed option. */
export function Modes<T extends string>({
  label,
  options,
  value,
  variant = 'underline',
  disabled,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, ReactNode])[];
  value: T;
  variant?: 'underline' | 'segmented';
  disabled?: T;
  onChange: (value: T) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = group.current!,
      button = element.querySelector<HTMLButtonElement>(
        `[data-mode="${value}"]`,
      )!,
      bar = element.querySelector<HTMLElement>('.ind')!;
    const place = () => {
      bar.style.setProperty('--x', `${button.offsetLeft}px`);
      bar.style.setProperty('--w', `${button.offsetWidth}px`);
      bar.style.setProperty('--k', String(button.offsetWidth / 100));
    };
    const observer = new ResizeObserver(place);
    observer.observe(element);
    place();
    return () => observer.disconnect();
  }, [value]);
  return (
    <div
      className={variant === 'segmented' ? 'modes modes-segmented' : 'modes'}
      ref={group}
      role="group"
      aria-label={label}
    >
      <i className="ind" aria-hidden="true" />
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          className="mode"
          data-mode={option}
          disabled={option === disabled}
          aria-pressed={value === option}
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
