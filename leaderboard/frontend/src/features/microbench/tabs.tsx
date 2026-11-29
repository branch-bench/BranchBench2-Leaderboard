import { clsx } from 'clsx';
import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { useTip } from '../../components/tip';
import { BRANCH_OPERATIONS, type BranchOperation } from './operations';

/** A sheet of the Microbenchmark: the overview, one branch operation, or the data operations. */
export type MicroTab = '' | BranchOperation | 'data';

interface TabItem {
  readonly id: MicroTab;
  readonly label: string;
  /** A rule separates this tab from the tab before it. */
  readonly separated?: boolean;
}

/** The tabs in order: Overview, the eight branch operations, then Data ops when the host has such records. */
export const microTabs = (hasDataOps: boolean): readonly TabItem[] => [
  { id: '', label: 'Overview' },
  ...BRANCH_OPERATIONS.map((operation, index) => ({
    id: operation,
    label: operation,
    separated: index === 0,
  })),
  ...(hasDataOps
    ? [{ id: 'data', label: 'Data ops', separated: true } as const]
    : []),
];

export const tabId = (tab: MicroTab) => `micro-tab-${tab || 'overview'}`;

const SIMULATION_HELP_TEXT =
  'When checked, the benchmark adapter may implement missing or differing branch operations over the database’s own snapshots or clones without copying rows outside the database. Uncheck to view native-only runs.';

export function SimulationCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  const helpId = useId();
  const tip = useTip();
  const tipContent = () => (
    <>
      <b>Simulation</b>
      {SIMULATION_HELP_TEXT}
    </>
  );
  const hoverTarget = tip.target(tipContent);
  return (
    <div className="micro-sim-control">
      <label className="micro-sim-label" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          className="micro-sim-check"
          checked={checked}
          aria-describedby={helpId}
          onChange={(event) => {
            tip.hide();
            onChange(event.target.checked);
          }}
        />
        <span>Simulation</span>
      </label>
      <button
        type="button"
        className="micro-info-btn"
        aria-label="About simulation mode"
        aria-describedby={helpId}
        onPointerEnter={hoverTarget.onPointerEnter}
        onPointerLeave={hoverTarget.onPointerLeave}
        onFocus={hoverTarget.onFocus}
        onBlur={hoverTarget.onBlur}
        onClick={(event) => {
          hoverTarget.onFocus({ currentTarget: event.currentTarget });
        }}
      >
        <span aria-hidden="true">?</span>
      </button>
      <span id={helpId} className="sr-only">
        {SIMULATION_HELP_TEXT}
      </span>
    </div>
  );
}

/** The sheets as a tab list. Arrow keys, Home and End select a tab and move focus to it. */
export function OperationTabBar({
  tabs,
  active,
  onSelect,
}: {
  tabs: readonly TabItem[];
  active: MicroTab;
  onSelect: (tab: MicroTab) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Map<MicroTab, HTMLButtonElement>>(new Map());

  useEffect(() => {
    const container = listRef.current;
    const el = tabRefs.current.get(active);
    if (!container || !el || container.scrollWidth <= container.clientWidth)
      return;
    const targetLeft = el.offsetLeft;
    const targetRight = targetLeft + el.offsetWidth;
    if (targetLeft < container.scrollLeft) {
      container.scrollTo({ left: Math.max(0, targetLeft - 16) });
    } else if (targetRight > container.scrollLeft + container.clientWidth) {
      container.scrollTo({
        left: targetRight - container.clientWidth + 16,
      });
    }
  }, [active]);

  const onKeyDown = (
    index: number,
    event: KeyboardEvent<HTMLButtonElement>,
  ) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const target = tabs[nextIndex]!;
    onSelect(target.id);
    tabRefs.current.get(target.id)?.focus();
  };

  return (
    <div className="micro-op-bar">
      <div
        ref={listRef}
        className="micro-op-tabs"
        role="tablist"
        aria-label="Branch operations"
      >
        {tabs.map((tab, index) => {
          const isSelected = tab.id === active;
          return (
            <button
              key={tab.id || 'overview'}
              ref={(node) => {
                if (node) tabRefs.current.set(tab.id, node);
                else tabRefs.current.delete(tab.id);
              }}
              type="button"
              role="tab"
              id={tabId(tab.id)}
              className={clsx(
                'micro-op-tab',
                tab.separated && 'has-sep',
                tab.id !== '' && tab.id !== 'data' && 'is-verb',
              )}
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onSelect(tab.id)}
              onKeyDown={(event) => onKeyDown(index, event)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
