import { useId } from 'react';
import { useTip } from './tip';

const EXECUTION_MODE_HELP =
  'Native only tests the database’s own branch operations. With simulation enabled, the adapter can supply missing operations or match their required behavior using the database’s own versioned data.';

/** Info trigger that explains Simulation vs. Native only on hover, focus, or click without repeating text inline. */
export function ExecutionModeInfo() {
  const helpId = useId();
  const tip = useTip();
  const hoverTarget = tip.target(() => (
    <>
      <b>Execution mode</b>
      {EXECUTION_MODE_HELP}
    </>
  ));
  return (
    <>
      <button
        type="button"
        className="micro-info-btn"
        aria-label="About execution modes"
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
        {EXECUTION_MODE_HELP}
      </span>
    </>
  );
}
