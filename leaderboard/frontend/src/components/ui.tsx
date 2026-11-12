import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type HTMLAttributes,
} from 'react';
import TomSelect from 'tom-select/base';
import type { PublishedRecord } from '../data/types';
import { useApp } from '../app/context';
import { gib, HOSTING } from '../domain/format';

export interface SelectOption {
  value: string;
  label: string;
  group?: string;
}
export function Select({
  id,
  label,
  options,
  value,
  onChange,
  description,
  describedBy,
  title,
  disabled = false,
}: {
  id: string;
  label: string;
  options: readonly SelectOption[];
  value: string;
  onChange: (value: string) => void;
  description?: string;
  describedBy?: string;
  title?: string;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLSelectElement>(null),
    control = useRef<TomSelect | null>(null),
    change = useRef(onChange);
  useLayoutEffect(() => {
    change.current = onChange;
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
    if (description)
      instance.control.setAttribute('aria-describedby', `${id}-description`);
    if (describedBy)
      instance.control.setAttribute('aria-describedby', describedBy);
    if (title) instance.control.title = title;
    control.current = instance;
    return () => {
      instance.destroy();
      control.current = null;
    };
  }, [id, description, describedBy, title]);
  const optionsKey = JSON.stringify(options);
  useLayoutEffect(() => {
    const instance = control.current!;
    const items: SelectOption[] = JSON.parse(optionsKey) as SelectOption[];
    instance.clear(true);
    instance.clearOptions();
    instance.clearOptionGroups();
    for (const group of new Set(
      items.flatMap((o) => (o.group ? [o.group] : [])),
    ))
      instance.addOptionGroup(group, { label: group });
    instance.addOptions(
      items.map((o) => ({ value: o.value, text: o.label, optgroup: o.group })),
    );
    instance.setValue(value, true);
    if (disabled || !items.length) instance.disable();
    else instance.enable();
    instance.refreshOptions(false);
  }, [optionsKey, value, disabled]);
  return (
    <div className={`select-field ${id === 'host-cpu' ? 'host-field' : ''}`}>
      <label htmlFor={id}>{label}</label>
      <select ref={ref} id={id} defaultValue={value} />
      {description && <p id={`${id}-description`}>{description}</p>}
    </div>
  );
}
const scrollPositions = new Map<string, { left: number; top: number }>();
let scrollSuite: string | null = null;
export function ScrollRegion({
  label,
  children,
  hint = 'Scroll sideways to see every column.',
  scrollKey,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  scrollKey?: string;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [overflow, setOverflow] = useState(false);
  const { state } = useApp();
  useLayoutEffect(() => {
    if (!scrollKey) return;
    if (scrollSuite !== state.suite) {
      scrollPositions.clear();
      scrollSuite = state.suite;
    }
    const element = ref.current!;
    return () => {
      if (element.clientWidth > 0)
        scrollPositions.set(scrollKey, {
          left: element.scrollLeft,
          top: element.scrollTop,
        });
    };
  }, [scrollKey, state.suite]);
  useEffect(() => {
    const element = ref.current!;
    const check = () => {
      const saved = scrollKey ? scrollPositions.get(scrollKey) : undefined;
      if (saved && element.clientWidth > 0) {
        element.scrollLeft = saved.left;
        element.scrollTop = saved.top;
        scrollPositions.delete(scrollKey!);
      }
      setOverflow(element.scrollWidth > element.clientWidth);
    };
    const observer = new ResizeObserver(check);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    check();
    return () => observer.disconnect();
  }, [children, scrollKey]);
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
export function Icon({
  kind = 'chevron',
  className = 'icon',
}: {
  kind?: 'check' | 'chevron' | 'sortable' | 'up' | 'down' | 'micro' | 'macro';
  className?: string;
}) {
  const paths = {
    check: ['M3.5 8.4l3 3 6-6.6'],
    chevron: ['M6 3.5L10.5 8 6 12.5'],
    sortable: ['M5 6.5L8 3.5l3 3', 'M5 9.5l3 3 3-3'],
    up: ['M8 12.5v-9', 'M4.5 7L8 3.5 11.5 7'],
    down: ['M8 3.5v9', 'M4.5 9L8 12.5 11.5 9'],
    micro: ['M8.8 2L3.8 8.8h3.9l-.5 5.2l5-6.8H8.3L8.8 2Z'],
    macro: [
      'M4.5 5v6M4.5 8h4a2.5 2.5 0 0 0 2.5-2.5V5',
      'M4.5 3.5a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5',
      'M4.5 9a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5',
      'M11 3.5a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5',
    ],
  };
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      {paths[kind].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
export function BestMark({ text = 'Fastest' }: { text?: string }) {
  return (
    <span className="best-mark" role="img" aria-label={text}>
      <Icon kind="check" />
    </span>
  );
}
export function HeatKey({
  dimension = 'row',
  label = 'Deeper shading is closer to the fastest time',
}: {
  dimension?: string;
  label?: string;
}) {
  return (
    <span className="heat-key" role="img" aria-label={label}>
      <span className="heat-scope">Per {dimension}</span>
      <span>Slower</span>
      <span className="heat-ramp" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((level) => (
          <span key={level} className="heat" data-heat={level} />
        ))}
      </span>
      <span>Faster</span>
    </span>
  );
}
export function Parts({
  items,
}: {
  items: readonly (string | null | undefined | false)[];
}) {
  return (
    <>
      {items.filter(Boolean).map((item, index) => (
        <span key={`${index}-${item}`} className="nowrap">
          {index ? ' · ' : ''}
          {item}
        </span>
      ))}
    </>
  );
}
export function MetaGrid({
  items,
}: {
  items: readonly (readonly [string, ReactNode])[];
}) {
  return (
    <dl className="meta-grid">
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
export function SystemHeader({
  record,
  rank,
  name = record.system,
  meta = [],
}: {
  record: PublishedRecord;
  rank?: number | false;
  name?: string;
  meta?: readonly string[];
}) {
  const spec =
    record.hosted === 'yes'
      ? 'region' in record
        ? String(record.region ?? '')
        : null
      : [
          record.environment?.cpus
            ? `${record.environment.cpus} logical CPUs`
            : null,
          gib(record.environment?.memory_bytes, 0),
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <span className="system-identity">
      {rank !== false && (
        <span
          className={`rank-number${rank === 1 ? ' rank-leader' : ''}`}
          aria-hidden="true"
        >
          {rank ?? '—'}
        </span>
      )}
      <span
        className="system-icon"
        data-system={record.system.toLowerCase().replace(/\s+/g, '-')}
        aria-hidden="true"
      >
        {record.system.slice(0, 1)}
      </span>
      <span className="system-text">
        {rank !== false && (
          <span className="sr-only">
            {rank ? `Rank ${rank}, ` : 'Not ranked, '}
          </span>
        )}
        <span className="system-title">
          <span className="system-name">{name}</span>
          <span className="hosting-badge" data-hosted={record.hosted}>
            {HOSTING[record.hosted]}
          </span>
          {spec && <span className="spec-badge">{spec}</span>}
        </span>
        <span className="system-meta">
          <Parts items={meta} />
        </span>
      </span>
    </span>
  );
}
export function Chip({
  id,
  summary,
  children,
  className = '',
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
      className={`chip ${className}`}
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
export function FilterChips({
  macro = false,
  children,
}: {
  macro?: boolean;
  children?: ReactNode;
}) {
  const { state, update } = useApp();
  const fields = macro
    ? (['macroHosted', 'macroSystem', 'macroMachine', 'macroTag'] as const)
    : (['hosted', 'system', 'machine', 'tag'] as const);
  const names = ['Hosting', 'Systems', 'Machine', 'Capabilities'];
  const reset = () =>
    update(
      Object.fromEntries(
        fields.map((key) => [
          key,
          Object.fromEntries(Object.keys(state[key]).map((v) => [v, true])),
        ]),
      ),
    );
  return (
    <div
      className={`filter-bar${state.matrix[state.suite].filters ? ' filters-expanded' : ''}`}
      id={macro ? 'macro-filters' : 'micro-filters'}
    >
      {fields.map((key, index) => {
        const map = state[key],
          values = Object.keys(map),
          on = values.filter((v) => map[v]),
          all = on.length === values.length,
          label = (v: string) => (index === 0 ? HOSTING[v] : v);
        const set = (next: Readonly<Record<string, boolean>>) =>
          update({ [key]: next });
        return values.length < 2 ? null : (
          <Chip
            key={key}
            id={`${macro ? 'macro-' : ''}chip-${['hosted', 'system', 'machine', 'tag'][index]}`}
            className={all ? '' : 'chip-active'}
            summary={
              <>
                <span className="chip-label">{names[index]}</span>{' '}
                <span className="chip-value">
                  {all
                    ? 'All'
                    : on.length === 1
                      ? label(on[0])
                      : on.length
                        ? `${on.length} of ${values.length}`
                        : 'None'}
                </span>
              </>
            }
          >
            <div className="chip-menu" role="group" aria-label={names[index]}>
              <label className="chip-option">
                <input
                  type="checkbox"
                  checked={all}
                  onChange={() =>
                    set(Object.fromEntries(values.map((v) => [v, !all])))
                  }
                />{' '}
                All
              </label>
              {values.map((v) => (
                <label key={v} className="chip-option">
                  <input
                    type="checkbox"
                    checked={map[v]}
                    onChange={() => set({ ...map, [v]: !map[v] })}
                  />{' '}
                  {label(v)}
                </label>
              ))}
            </div>
          </Chip>
        );
      })}
      {children}
      <button
        className="chip-reset"
        type="button"
        hidden={fields.every((key) => Object.values(state[key]).every(Boolean))}
        onClick={reset}
      >
        Reset filters
      </button>
    </div>
  );
}
