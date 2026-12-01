import type { KeyboardEvent } from 'react';
import { useApp } from '../../app/context';
import { routeHash } from '../../app/routes';
import { Disclosure } from '../../components/disclosure';
import {
  EvidenceDrawer,
  EvidenceHead,
  EvidenceReading,
  EvidenceSource,
  ReadingValue,
} from '../../components/evidence-drawer';
import { MetaGrid } from '../../components/meta';
import { OutcomeChip } from '../../components/status';
import { Stepper } from '../../components/stepper';
import {
  branchModeLabel,
  capitalize,
  fixed,
  fmt,
  ordinal,
  systemLabel,
} from '../../domain/format';
import {
  analysisWorkerTime,
  branchOperations,
  checkCounts,
  completion,
  macroEngineCommit,
  paperOutcome,
  paperOutcomeText,
  runnerAudit,
  sameModeCohortPair,
  scenarioDataWorkerSec,
  statusKind,
  storageFacts,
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
              {spec.terms.length > 0 && (
                <Disclosure title="Symbols">
                  <dl className="driver-terms">
                    {spec.terms.map(([term, description]) => (
                      <div key={term}>
                        <dt>{term}</dt>
                        <dd>{description}</dd>
                      </div>
                    ))}
                    {workflowKey !== 'context_mgmt' &&
                      workflowKey !== 'multi_agent' && (
                        <div>
                          <dt>W</dt>
                          <dd>TPC-C warehouses (default W = 1)</dd>
                        </div>
                      )}
                  </dl>
                </Disclosure>
              )}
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
                Scenario ranking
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
      <EvidenceHead
        titleId="ev-title"
        title={systemLabel(row, sequence)}
        lead={
          <Stepper
            position={sequence.indexOf(row) + 1}
            total={sequence.length}
            label="Result"
            onStep={onStep}
          />
        }
        onClose={onClose}
      >
        {spec.name}
      </EvidenceHead>
      {time !== null ? (
        <EvidenceReading
          summary={
            rank === 1
              ? of > 1
                ? `Fastest of ${of} on this scenario.`
                : 'The only correct (✓) time on this scenario.'
              : `${capitalize(ordinal(rank ?? 0))} of ${of}, ${fixed(time - (best?.time ?? time))} s behind ${best ? systemLabel(best.campaign, sequence) : ''}.`
          }
          note="Wall-clock elapsed time. Includes stopping background traffic."
        >
          <ReadingValue value={fixed(time)} unit="s" />
        </EvidenceReading>
      ) : (
        <EvidenceReading summary={attempt.outcome.reasons[0] || undefined}>
          <OutcomeChip kind={kind} />
        </EvidenceReading>
      )}
      <MetaGrid
        className="facts"
        items={[
          ['Correctness', paperOutcomeText(paperOutcome(attempt))],
          time !== null
            ? ['Wall-clock elapsed', secondsOrMissing(time)]
            : [
                completedWithFailedChecks
                  ? 'Wall-clock elapsed (unranked, failed checks)'
                  : 'Wall-clock elapsed, partial',
                secondsOrMissing(attempt.outcome.elapsed_sec),
              ],
          ['Execution mode', branchModeLabel(row.native_only)],
          [branchModeLabel(!row.native_only), otherModeText],
          ['Runner audit', runnerAudit(attempt)],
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
          ...storageFacts(attempt.evidence),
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
        {/* A run made by the engine repository's own workflow has no separate leaderboard source. */}
        {row.commit === engineCommit
          ? ''
          : `Leaderboard source ${row.commit.slice(0, 7)}. `}
        Recorded {row.started.slice(0, 10)}.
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
      <EvidenceSource href={attempt.source}>Raw record JSON</EvidenceSource>
    </>
  );
}

function onStepArrow(
  step: (direction: 1 | -1) => void,
): (event: KeyboardEvent) => void {
  return (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if ((event.target as HTMLElement).closest('input, select, textarea'))
      return;
    event.preventDefault();
    step(event.key === 'ArrowRight' ? 1 : -1);
  };
}

function ResultDrawer({
  result,
  row,
  workflowKey,
  stats,
}: {
  result: Result;
  row: MacroRecord;
  workflowKey: WorkflowKey;
  stats: Stats;
}) {
  const fade = useCrossfade(`ev-${result.pick?.id ?? ''}-${workflowKey}`);
  return (
    <EvidenceDrawer
      titleId="ev-title"
      onClose={result.close}
      onKeyDown={onStepArrow(result.step)}
      contentRef={fade}
    >
      <EvidencePanel
        row={row}
        workflowKey={workflowKey}
        stats={stats}
        sequence={result.sequence}
        onStep={result.step}
        onSelectCampaign={(campaign) => result.open(campaign, workflowKey)}
        onClose={result.close}
      />
    </EvidenceDrawer>
  );
}

/**
 * The panel paired with a table: the workflow stays in place, and an opened result overlays it in a modal drawer.
 * Arrow keys inside either step through workflows or results, but never out of a text field.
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
  const shownRows = [...shown];
  const leading = stats[workflowKey].timed.find((entry) =>
    shown.has(entry.campaign),
  );
  const lead =
    archiveLead === undefined
      ? leading
        ? {
            system: systemLabel(leading.campaign, shownRows),
            time: leading.time,
            open: (opener: HTMLButtonElement) =>
              result.open(leading.campaign, workflowKey, opener),
          }
        : null
      : archiveLead;
  const fade = useCrossfade(`wf-${workflowKey}`);
  return (
    <>
      <section
        className="pair"
        aria-labelledby="p-title"
        onKeyDown={onStepArrow(onStepWorkflow)}
      >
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
      {result.row && result.pick && (
        <ResultDrawer
          result={result}
          row={result.row}
          workflowKey={result.pick.key}
          stats={stats[result.pick.key]}
        />
      )}
    </>
  );
}
