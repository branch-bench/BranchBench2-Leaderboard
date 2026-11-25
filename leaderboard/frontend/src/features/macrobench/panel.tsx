import type { KeyboardEvent } from 'react';
import { useApp } from '../../app/context';
import { Icon } from '../../components/icon';
import { MetaGrid } from '../../components/meta';
import { StatusChip } from '../../components/status';
import { Stepper } from '../../components/stepper';
import { capitalize, fixed, ordinal } from '../../domain/format';
import {
  analysisWorkerTime,
  checkCounts,
  completion,
  statusKind,
  workCounts,
} from './domain';
import { BranchDiagram } from './diagram';
import { count, type Stats } from './board';
import { useCatalog } from './hooks';
import { useCrossfade, type Result } from './result';
import type { MacroRecord, WorkflowKey } from './types';

/** The sorted workflow above the table: its branch history, procedure, and fastest result. */
function WorkflowPanel({
  workflowKey,
  best,
  detail,
  onStep,
  onOpen,
  onRank,
}: {
  workflowKey: WorkflowKey;
  /** The fastest result among the rows on screen, so its evidence can always open. */
  best: Stats['timed'][number] | undefined;
  detail: boolean;
  onStep: (direction: 1 | -1) => void;
  onOpen: (row: MacroRecord) => void;
  onRank?: () => void;
}) {
  const { keys, workflow } = useCatalog(),
    spec = workflow(workflowKey),
    scenarioStepper = (
      <Stepper
        position={keys.indexOf(workflowKey) + 1}
        total={keys.length}
        label="Workflow"
        onStep={onStep}
      />
    ),
    configuration = spec.configuration ? (
      <p className="workflow-config">
        <b>Benchmark scenario configuration</b>
        <span>{spec.configuration}</span>
      </p>
    ) : null;
  if (!detail) {
    return (
      <div className="workflow-summary">
        <div className="workflow-copy">
          <div className="p-top">
            <h2 id="p-title" tabIndex={-1}>
              {spec.name}
            </h2>
          </div>
          {spec.summary && (
            <section
              className="workflow-method"
              aria-labelledby={`workflow-summary-${workflowKey}`}
            >
              <h3 id={`workflow-summary-${workflowKey}`}>
                Branching operations
              </h3>
              <p className="workflow-operation-summary">{spec.summary}</p>
            </section>
          )}
          {configuration}
        </div>
        {spec.summaryDiagram && (
          <BranchDiagram
            spec={spec.summaryDiagram}
            name={spec.name}
            description={spec.alt}
            showCaption={false}
            stepwise
          />
        )}
        <div className="workflow-result">
          <div className="best">
            {best ? (
              <>
                <p className="best-rank">1st place</p>
                <p className="best-label">Wall-clock elapsed time</p>
                <p className="best-system">{best.campaign.system}</p>
                <p className="best-reading">
                  {fixed(best.time)} <span>s</span>
                </p>
                <button
                  type="button"
                  className="link"
                  onClick={() => onOpen(best.campaign)}
                >
                  View invariant-check results
                </button>
                <p className="best-note">
                  Invariant checks ensure the operation’s resulting database
                  state is correct.
                </p>
              </>
            ) : (
              <p className="best-empty">
                No system on screen has a verified attempt at this workflow.
              </p>
            )}
          </div>
          <div className="actions">
            {scenarioStepper}
            <button type="button" className="btn rank-action" onClick={onRank}>
              End-to-end performance
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="p-top">
        <h2 id="p-title" tabIndex={-1}>
          About this workflow
        </h2>
        {scenarioStepper}
      </div>
      {spec.story && <p className="story">{spec.story}</p>}
      {configuration}
      {spec.diagram && (
        <BranchDiagram
          spec={spec.diagram}
          name={spec.name}
          description={spec.alt}
        />
      )}
      {spec.ops.length > 0 && (
        <p className="ops-line">
          <b>Operations:</b> {spec.ops.join(', ')}.
        </p>
      )}
      <div className="actions">
        <a
          className="link"
          href={`#workflows?workflow=${encodeURIComponent(workflowKey)}`}
        >
          Workflow explorer
        </a>
        <a className="link" href="#macro-guide">
          Methodology
        </a>
      </div>
    </>
  );
}

const ofTotal = (n: number | undefined, total: number | undefined) =>
  n === undefined || total === undefined ? 'Not recorded' : `${n} of ${total}`;
const secondsOrMissing = (value: number | null | undefined) =>
  typeof value === 'number' ? `${fixed(value)} s` : 'Not recorded';

/** One result first, then six facts, then the full record one action away. */
function EvidencePanel({
  row,
  workflowKey,
  stats,
  sequence,
  onStep,
  onClose,
}: {
  row: MacroRecord;
  workflowKey: WorkflowKey;
  stats: Stats;
  sequence: readonly MacroRecord[];
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
}) {
  const { openEvidence } = useApp(),
    { keys, workflow } = useCatalog(),
    spec = workflow(workflowKey),
    attempt = row.attempts[workflowKey],
    time = completion(row, workflowKey),
    work = workCounts(attempt.evidence),
    checks = checkCounts(attempt.evidence),
    worker = analysisWorkerTime(row, workflowKey),
    rank = stats.rank.get(row),
    of = stats.timed.length,
    best = stats.timed[0];
  const checkText = !checks
    ? 'Not recorded'
    : !checks.enabled
      ? 'Disabled'
      : checks.checked
        ? `${checks.passed} of ${checks.checked} passed`
        : 'None applicable';
  return (
    <>
      <div className="p-top">
        <Stepper
          position={sequence.indexOf(row) + 1}
          total={sequence.length}
          label="Result"
          onStep={onStep}
        />
        <button type="button" className="close" onClick={onClose}>
          <Icon kind="close" />
          Close
        </button>
      </div>
      <div className="ev-name">
        <h2 id="p-title" tabIndex={-1}>
          {row.system}
        </h2>
        <p>{spec.name}</p>
        {row.demo && <p className="demo-note">{row.note}</p>}
      </div>
      {time !== null ? (
        <div className="reading">
          <span className="v">
            {fixed(time)}
            <span className="unit">s</span>
          </span>
          <span className="r">
            {rank === 1
              ? of > 1
                ? `Fastest of ${of} on this workflow.`
                : 'The only verified time on this workflow.'
              : `${capitalize(ordinal(rank ?? 0))} of ${of}, ${fixed(time - (best?.time ?? time))} s behind ${best?.campaign.system ?? ''}.`}
          </span>
          <span className="n">
            Wall-clock elapsed time. Includes stopping background traffic.
            Excludes setup and cleanup.
          </span>
        </div>
      ) : (
        <div className="reading">
          <span className="v">
            <StatusChip kind={statusKind(attempt)} />
          </span>
          {attempt.outcome.reasons[0] && (
            <span className="r">{attempt.outcome.reasons[0]}</span>
          )}
          <span className="n">
            No completion time. Only a verified attempt receives one.
          </span>
        </div>
      )}
      <MetaGrid
        className="facts"
        items={[
          ...(time !== null
            ? ([
                ['Status', <StatusChip kind="verified" />],
                ['Setup time', secondsOrMissing(attempt.outcome.setup_sec)],
              ] as const)
            : ([
                [
                  'Elapsed, partial',
                  secondsOrMissing(attempt.outcome.elapsed_sec),
                ],
              ] as const)),
          ['Work units', ofTotal(work?.succeeded, work?.expected)],
          ['Correctness checks', checkText],
          ...(time !== null
            ? ([
                [
                  'Branch ops, worker time',
                  secondsOrMissing(worker?.branch_sec),
                ],
                ['Data ops, worker time', secondsOrMissing(worker?.data_sec)],
              ] as const)
            : ([
                [
                  'Verified workflows',
                  `${keys.filter((key) => row.attempts[key].outcome.status === 'verified').length} of ${count(keys.length)}`,
                ],
              ] as const)),
        ]}
      />
      <div className="ev-links">
        <button
          type="button"
          className="link"
          id="open-record"
          aria-haspopup="dialog"
          onClick={(event) =>
            openEvidence({
              suite: 'macro',
              campaign: row,
              workflow: workflowKey,
              opener: event.currentTarget.id,
            })
          }
        >
          Open the full record
        </button>
        <a
          className="link"
          href={attempt.source}
          target="_blank"
          rel="noopener"
        >
          Raw record JSON<span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
      <p className="ev-prov">
        v{row.version}.{row.tags.length ? ` ${row.tags.join(', ')}.` : ''}{' '}
        Engine {row.commit.slice(0, 7)}. Recorded {row.started.slice(0, 10)}.
      </p>
    </>
  );
}

/**
 * The panel paired with a table: the workflow by default, or one result's evidence while a result is open.
 * Arrow keys inside it step through workflows or results, but never out of a text field.
 */
export function PairedPanel({
  result,
  stats,
  shown,
  workflowKey,
  detail = false,
  onStepWorkflow,
  onRank,
}: {
  result: Result;
  stats: Readonly<Record<WorkflowKey, Stats>>;
  /** The rows on screen, among which the panel names the fastest. */
  shown: ReadonlySet<MacroRecord>;
  workflowKey: WorkflowKey;
  detail?: boolean;
  onStepWorkflow: (direction: 1 | -1) => void;
  onRank?: () => void;
}) {
  const fade = useCrossfade(
    result.pick
      ? `ev-${result.pick.id}-${result.pick.key}`
      : `wf-${workflowKey}`,
  );
  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if ((event.target as HTMLElement).closest('input, select, textarea'))
      return;
    event.preventDefault();
    (result.row ? result.step : onStepWorkflow)(
      event.key === 'ArrowRight' ? 1 : -1,
    );
  };
  return (
    <section
      className={result.row ? 'pair ev' : 'pair'}
      aria-labelledby="p-title"
      onKeyDown={keyDown}
    >
      <div className="pair-box">
        {result.row && result.pick ? (
          <div className="pair-in" key="ev" ref={fade}>
            <EvidencePanel
              row={result.row}
              workflowKey={result.pick.key}
              stats={stats[result.pick.key]}
              sequence={result.sequence}
              onStep={result.step}
              onClose={result.close}
            />
          </div>
        ) : (
          <div className="pair-in" key="wf" ref={fade}>
            <WorkflowPanel
              workflowKey={workflowKey}
              best={stats[workflowKey].timed.find((entry) =>
                shown.has(entry.campaign),
              )}
              detail={detail}
              onStep={onStepWorkflow}
              onOpen={(row) => result.open(row, workflowKey)}
              onRank={onRank}
            />
          </div>
        )}
      </div>
    </section>
  );
}
