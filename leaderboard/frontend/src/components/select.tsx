import { useLayoutEffect, useRef, type ReactNode } from 'react';
import TomSelect from 'tom-select/base';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

/**
 * A Tom Select control over a native select. React renders the label and the select; Tom Select owns the control it
 * builds around them, so React never reconciles those nodes.
 */
export function Select({
  id,
  label,
  options,
  value,
  onChange,
  describedBy,
  className,
}: {
  id: string;
  label: ReactNode;
  options: readonly SelectOption[];
  value: string;
  onChange: (value: string) => void;
  describedBy?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSelectElement>(null),
    control = useRef<TomSelect | null>(null),
    change = useRef(onChange),
    latest = useRef(value);
  useLayoutEffect(() => {
    change.current = onChange;
    latest.current = value;
  });
  useLayoutEffect(() => {
    const select = ref.current!;
    const instance = new TomSelect(select, {
      create: false,
      onDelete: () => false,
      controlInput: null,
      maxOptions: null,
      closeAfterSelect: true,
      dropdownParent: 'body',
      wrapperClass: 'ts-wrapper benchmark-select',
      dropdownClass: 'ts-dropdown benchmark-select-menu',
      onChange: (next: string) => change.current(next),
    });
    select.setAttribute('aria-hidden', 'true');
    if (describedBy)
      instance.control.setAttribute('aria-describedby', describedBy);
    control.current = instance;
    return () => {
      instance.destroy();
      control.current = null;
    };
  }, [id, describedBy]);
  const optionsKey = JSON.stringify(options);
  useLayoutEffect(() => {
    const instance = control.current!;
    const items = JSON.parse(optionsKey) as SelectOption[];
    instance.clear(true);
    instance.clearOptions();
    instance.addOptions(
      items.map((option) => ({ value: option.value, text: option.label })),
    );
    instance.setValue(latest.current, true);
    if (items.length) instance.enable();
    else instance.disable();
    instance.refreshOptions(false);
  }, [optionsKey]);
  useLayoutEffect(() => {
    const instance = control.current!;
    if (instance.getValue() !== value) instance.setValue(value, true);
  }, [value]);
  return (
    <div className={className ? `select-field ${className}` : 'select-field'}>
      <label htmlFor={id}>{label}</label>
      <select ref={ref} id={id} defaultValue={value} />
    </div>
  );
}
