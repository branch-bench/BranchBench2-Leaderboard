import type { KeyboardEvent } from 'react';
import { useApp } from '../../app/context';
import { routeHash } from '../../app/routes';
import { EvidenceDrawer } from '../../components/evidence-drawer';
import { Icon } from '../../components/icon';
import { MetaGrid } from '../../components/meta';
import { Stepper } from '../../components/stepper';
import {
  branchModeLabel,
  capitalize,
  fixed,
  fmt,
  formatBytes,
  ordinal,
} from '../../domain/format';
import { STATUS_LABELS } from '../../domain/status';
import {
  analysisWorkerTime,
  branchOperations,
  checkCounts,
  completion,
  macroEngineCommit,
  macroStorageEvidence,
  paperOutcome,
  paperOutcomeText,
  runnerAudit,
  sameModeCohortPair,
  scenarioDataWorkerSec,
  statusKind,
  table4VerbSupport,
  workCounts,
  type Table4VerbEntry,
} from './domain';
import { BranchDiagram } from './diagram';
import { count, type Stats } from './board';
import { CampaignDetails } from './campaign';
import { useCatalog, useMacroSelection } from './hooks';
import { useCrossfade, type Result } from './result';
import type { MacroRecord, TimetableRow, WorkflowKey } from './types';

interface WorkflowLead {
  readonly system: string;
  readonly time: number;
  readonly open: (opener: HTMLButtonElement) => void;
}

/** The sorted workflow above the table: its branch history, procedure, and fastest result. */
function WorkflowPanel({
  workflowKey,
  best,
  detail,
  preview,
  onStep,
  onRank,
}: {
  workflowKey: WorkflowKey;
  /** The fastest result among the rows on screen, so its evidence can always open. */
  best: WorkflowLead | null;
  detail: boolean;
  preview: boolean;
  onStep: (direction: 1 | -1) => void;
  onRank?: () => void;
}) {
  const { bootstrap, state } = useApp(),
    { keys, workflow } = useCatalog(),
    spec = workflow(workflowKey),
    scenarioStepper = (
      <Stepper
        position={keys.indexOf(workflowKey) + 1}
        total={keys.length}
        label="Workflow"
        onStep={onStep}
      />
    );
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
                <p className="best-system">{best.system}</p>
                <p className="best-reading">
                  {fixed(best.time)} <span>s</span>
                </p>
                <button
                  type="button"
                  className="link"
                  id="workflow-leading-evidence"
                  onClick={(event) => best.open(event.currentTarget)}
                >
                  View evidence
                </button>
              </>
            ) : (
              <p className="best-empty">
                {preview
                  ? 'No system on screen has a preview time for this scenario.'
                  : 'No system on screen has a correct (✓) run for this scenario.'}
              </p>
            )}
          </div>
          <div className="actions">
            {scenarioStepper}
            {onRank && (
              <button
                type="button"
                className="btn rank-action"
                onClick={onRank}
              >
                End-to-end performance
              </button>
            )}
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
          href={routeHash(
            { ...state, macro: { ...state.macro, workflow: workflowKey } },
            bootstrap,
            '#workflows',
          )}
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

const secondsOrMissing = (value: number | null | undefined) =>
  typeof value === 'number' ? `${fixed(value)} s` : 'Not recorded';
/** Worker-seconds sum concurrent agents, so they are never printed as plain seconds. */
const workerSecondsOrMissing = (value: number | null | undefined) =>
  typeof value === 'number' ? `${fixed(value)} worker-sec` : 'Not recorded';

function summarizeTable4(entries: readonly Table4VerbEntry[]): string {
  const native = entries.filter((entry) => entry.code === 'N').length;
  const simulated = entries.filter((entry) => entry.code === 'S').length;
  const unsupported = entries.filter((entry) => entry.code === '—').length;
  return [
    native ? `${native} native (N)` : '',
    simulated ? `${simulated} simulated (S)` : '',
    unsupported ? `${unsupported} unsupported` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** One result first, then supporting measurements, then the full record one action away. */
function EvidencePanel({
  row,
  workflowKey,
  stats,
  sequence,
  onStep,
  onSelectCampaign,
  onClose,
}: {
  row: MacroRecord;
  workflowKey: WorkflowKey;
  stats: Stats;
  sequence: readonly MacroRecord[];
  onStep: (direction: 1 | -1) => void;
  onSelectCampaign: (campaign: MacroRecord) => void;
  onClose: () => void;
}) {
  const { keys, workflow } = useCatalog(),
    { onHost } = useMacroSelection(),
    spec = workflow(workflowKey),
    attempt = row.attempts[workflowKey],
    time = completion(row, workflowKey),
    work = workCounts(attempt.evidence),
    checks = checkCounts(attempt.evidence),
    worker = analysisWorkerTime(row, workflowKey),
    dataSec = worker ? scenarioDataWorkerSec(worker, workflowKey) : null,
    branch = branchOperations(attempt),
    storage = macroStorageEvidence(attempt.evidence),
    table4 = table4VerbSupport(attempt.evidence),
    completedWithFailedChecks =
      attempt.evidence?.status === 'completed' && (checks?.failed ?? 0) > 0,
    otherModeRun = onHost.find((candidate) =>
      sameModeCohortPair(candidate, row, keys),
    ),
    otherModeAttempt = otherModeRun?.attempts[workflowKey],
    otherModeText = otherModeAttempt
      ? paperOutcomeText(paperOutcome(otherModeAttempt))
      : 'Not run',
    kind = statusKind(attempt),
    rank = stats.rank.get(row),
    of = stats.timed.length,
    best = stats.timed[0],
    engineCommit = macroEngineCommit(row);
  const checkText = !checks
    ? 'Not recorded'
    : !checks.enabled
      ? 'Disabled'
      : checks.checked
        ? `${checks.passed} of ${checks.checked} passed${checks.not_applicable ? ` (${checks.not_applicable} N/A)` : ''}`
        : checks.not_applicable
          ? `0 evaluated (${checks.not_applicable} N/A)`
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
                ? `Fastest of ${of} on this scenario.`
                : 'The only correct (✓) time on this scenario.'
              : `${capitalize(ordinal(rank ?? 0))} of ${of}, ${fixed(time - (best?.time ?? time))} s behind ${best?.campaign.system ?? ''}.`}
          </span>
          <span className="n">
            Wall-clock elapsed time. Includes stopping background traffic.
          </span>
        </div>
      ) : (
        <div className="reading">
          <span className="v">
            <span className={`status-chip status-${kind}`}>
              <span className="outcome-mark outcome-fail" aria-hidden="true">
                ✗
              </span>
              <span className="status-word">{STATUS_LABELS[kind]}</span>
            </span>
          </span>
          {attempt.outcome.reasons[0] && (
            <span className="r">{attempt.outcome.reasons[0]}</span>
          )}
        </div>
      )}
      <MetaGrid
        className="facts"
        items={[
          [
            'Paper correctness (Table 5)',
            paperOutcomeText(paperOutcome(attempt)),
          ],
          ['Execution mode', branchModeLabel(row.native_only)],
          [`${branchModeLabel(!row.native_only)} (Table 5)`, otherModeText],
          ['Runner audit', runnerAudit(attempt)],
          time !== null
            ? ['Wall-clock elapsed', secondsOrMissing(time)]
            : [
                completedWithFailedChecks
                  ? 'Wall-clock elapsed (unranked, failed checks)'
                  : 'Wall-clock elapsed, partial',
                secondsOrMissing(attempt.outcome.elapsed_sec),
              ],
          [
            'Branch operations measured',
            branch ? `${fmt(branch.calls)} successful calls` : 'Not recorded',
          ],
          [
            'Logical work',
            work
              ? `${fmt(work.succeeded)} completed, ${fmt(work.expected)} expected`
              : 'Not recorded',
          ],
          ['Invariant checks', checkText],
          [
            'Branch operations, worker time',
            workerSecondsOrMissing(worker?.branch_sec),
          ],
          [
            'Data operations, worker time',
            worker
              ? dataSec !== null
                ? `${fixed(dataSec)} worker-sec`
                : 'Not recorded in summary'
              : 'Not recorded',
          ],
          ...(storage.measured
            ? ([
                ['Storage scope (§4.3)', storage.scope ?? 'Not recorded'],
                [
                  'Storage before branch deletion',
                  formatBytes(storage.beforeDelete) ?? 'Not measured',
                ],
                [
                  attempt.evidence?.status === 'completed'
                    ? 'Storage after branch deletion'
                    : 'Storage at run exit',
                  formatBytes(storage.afterWorkflow) ?? 'Not measured',
                ],
                [
                  'Storage after GC',
                  storage.afterGc !== null
                    ? (formatBytes(storage.afterGc) ?? 'Not measured')
                    : 'Not measured',
                ],
              ] as const)
            : ([['Storage (§4.3)', 'Not measured']] as const)),
          ...(table4
            ? ([
                ['Recorded adapter support (8 ops)', summarizeTable4(table4)],
              ] as const)
            : []),
          ...(time === null
            ? ([
                [
                  'Correct scenarios',
                  `${keys.filter((key) => completion(row, key) !== null).length} of ${count(keys.length)}`,
                ],
              ] as const)
            : []),
        ]}
      />
      <p className="ev-prov">
        v{row.version}.{row.tags.length ? ` ${row.tags.join(', ')}.` : ''}{' '}
        {engineCommit ? `Engine ${engineCommit.slice(0, 7)}. ` : ''}
        Leaderboard source {row.commit.slice(0, 7)}. Recorded{' '}
        {row.started.slice(0, 10)}.
      </p>
      <div className="record-details">
        <CampaignDetails
          evidence={{
            suite: 'macro',
            campaign: row,
            workflow: workflowKey,
            opener: '',
          }}
          compact
          onSelectCampaign={onSelectCampaign}
        />
      </div>
      <div className="ev-source">
        <a
          className="link"
          href={attempt.source}
          target="_blank"
          rel="noopener"
        >
          Raw record JSON<span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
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
  archiveLead,
  workflowKey,
  detail = false,
  onStepWorkflow,
  onRank,
}: {
  result: Result;
  stats: Readonly<Record<WorkflowKey, Stats>>;
  /** The rows on screen, among which the panel names the fastest. */
  shown: ReadonlySet<TimetableRow>;
  archiveLead?: WorkflowLead | null;
  workflowKey: WorkflowKey;
  detail?: boolean;
  onStepWorkflow: (direction: 1 | -1) => void;
  onRank?: () => void;
}) {
  const leading = stats[workflowKey].timed.find((entry) =>
    shown.has(entry.campaign),
  );
  const lead =
    archiveLead === undefined
      ? leading
        ? {
            system: leading.campaign.system,
            time: leading.time,
            open: (opener: HTMLButtonElement) =>
              result.open(leading.campaign, workflowKey, opener),
          }
        : null
      : archiveLead;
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
  if (result.row && result.pick)
    return (
      <EvidenceDrawer
        titleId="p-title"
        onClose={result.close}
        onKeyDown={keyDown}
      >
        <div className="pair-box">
          <div className="pair-in" ref={fade}>
            <EvidencePanel
              row={result.row}
              workflowKey={result.pick.key}
              stats={stats[result.pick.key]}
              sequence={result.sequence}
              onStep={result.step}
              onSelectCampaign={(campaign) =>
                result.open(campaign, result.pick!.key)
              }
              onClose={result.close}
            />
          </div>
        </div>
      </EvidenceDrawer>
    );
  return (
    <section className="pair" aria-labelledby="p-title" onKeyDown={keyDown}>
      <div className="pair-box">
        <div className="pair-in" ref={fade}>
          <WorkflowPanel
            workflowKey={workflowKey}
            best={lead}
            detail={detail}
            preview={archiveLead !== undefined}
            onStep={onStepWorkflow}
            onRank={onRank}
          />
        </div>
      </div>
    </section>
  );
}
