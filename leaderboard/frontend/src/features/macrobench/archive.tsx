import { useApp } from '../../app/context';
import { DetailTable } from '../../components/detail-table';
import { EvidenceDrawer } from '../../components/evidence-drawer';
import { Icon } from '../../components/icon';
import { MetaGrid } from '../../components/meta';
import { branchModeLabel, fixed, fmt, formatBytes } from '../../domain/format';
import type { MacroStatusKind } from '../../domain/status';
import { Disclosure } from './attempt';
import {
  branchCallCount,
  checkCounts,
  checkResults,
  evidenceOutcome,
  evidenceWorkerTime,
  macroStorageEvidence,
  PAPER_OUTCOMES,
  paperOutcomeText,
  scenarioDataWorkerSec,
  table4VerbSupport,
  unsupportedOps,
  workCounts,
} from './domain';
import { useCatalog } from './hooks';
import type { ArchiveRun } from './types';

const NOT_RECORDED = 'Not recorded';

const checksText = (run: ArchiveRun) => {
  const checks = checkCounts(run.evidence);
  if (!checks) return NOT_RECORDED;
  if (!checks.enabled) return 'Disabled';
  if (!checks.checked && checks.not_applicable)
    return `0 evaluated (${fmt(checks.not_applicable)} N/A)`;
  return `${fmt(checks.passed)} of ${fmt(checks.checked)} passed${checks.not_applicable ? ` (${fmt(checks.not_applicable)} N/A)` : ''}`;
};

/** The evidence of one imported run: what its summary file holds, and what it does not. */
export function ArchiveEvidencePanel({
  run,
  onClose,
}: {
  run: ArchiveRun;
  onClose: () => void;
}) {
  const { bootstrap } = useApp(),
    { workflow } = useCatalog(),
    evidence = run.evidence,
    outcome = evidenceOutcome(evidence),
    checks = checkCounts(evidence),
    work = workCounts(evidence),
    failedChecks = (checkResults(evidence.invariants) ?? [])
      .filter((result) => result.passed === false)
      .map((result) => result.name),
    completedWithFailedChecks =
      evidence.status === 'completed' && (checks?.failed ?? 0) > 0,
    calls = branchCallCount(evidence),
    unsupported = unsupportedOps(evidence),
    worker = evidenceWorkerTime(evidence),
    dataSec = worker ? scenarioDataWorkerSec(worker, run.scenario) : null,
    storage = macroStorageEvidence(evidence),
    table4 = table4VerbSupport(evidence),
    nativeOnly =
      evidence.native_only === true
        ? true
        : evidence.native_only === false
          ? false
          : null,
    otherModeRun =
      nativeOnly === null
        ? null
        : (bootstrap.macroArchive.find(
            (candidate) =>
              candidate.archive === run.archive &&
              candidate.backend === run.backend &&
              candidate.scenario === run.scenario &&
              candidate.evidence.native_only === !nativeOnly,
          ) ?? null),
    otherModeLabel =
      nativeOnly === null ? null : `${branchModeLabel(!nativeOnly)} (Table 5)`,
    otherModeValue = otherModeRun
      ? paperOutcomeText(evidenceOutcome(otherModeRun.evidence))
      : 'Not run',
    statusKind: MacroStatusKind =
      outcome === 'unsupported'
        ? 'unsupported'
        : outcome === 'timed_out'
          ? 'timed_out'
          : 'failed';
  return (
    <EvidenceDrawer titleId="archive-evidence-title" onClose={onClose}>
      <div className="pair-box">
        <div className="pair-in">
          <div className="p-top">
            <span />
            <button type="button" className="close" onClick={onClose}>
              <Icon kind="close" />
              Close
            </button>
          </div>
          <div className="ev-name">
            <h2 id="archive-evidence-title" tabIndex={-1}>
              {run.system}
            </h2>
            <p>
              {workflow(run.scenario).name} · BB2 archive {run.archive}
            </p>
          </div>
          {outcome === 'met' ? (
            <div className="reading">
              <span className="v">
                {fixed(run.elapsed_sec)}
                <span className="unit">s</span>
              </span>
              <span className="r">Recorded wall-clock elapsed time</span>
            </div>
          ) : (
            <div className="reading">
              <span className="v">
                <span className={`status-chip status-${statusKind}`}>
                  <span
                    className="outcome-mark outcome-fail"
                    aria-hidden="true"
                  >
                    ✗
                  </span>
                  <span className="status-word">{PAPER_OUTCOMES[outcome]}</span>
                </span>
              </span>
              <span className="r">
                Did not meet Table 5 correctness criteria.
              </span>
            </div>
          )}
          <MetaGrid
            className="facts"
            items={[
              ['Paper correctness (Table 5)', paperOutcomeText(outcome)],
              ['Runner audit', 'Not verified (imported archive)'],
              ['Execution mode', branchModeLabel(evidence.native_only)],
              ...(otherModeLabel
                ? ([[otherModeLabel, otherModeValue]] as const)
                : []),
              ...(outcome !== 'met'
                ? ([
                    [
                      completedWithFailedChecks
                        ? 'Wall-clock elapsed (unranked, failed checks)'
                        : 'Wall-clock elapsed, partial',
                      `${fixed(run.elapsed_sec)} s`,
                    ],
                  ] as const)
                : []),
              ['Invariant checks', checksText(run)],
              ...(failedChecks.length
                ? ([['Failed checks', failedChecks.join(', ')]] as const)
                : []),
              ...(work
                ? ([
                    [
                      'Logical work',
                      `${fmt(work.succeeded)} completed, ${fmt(work.expected)} expected${work.failed ? `, ${fmt(work.failed)} failed` : ''}${work.skipped ? `, ${fmt(work.skipped)} skipped` : ''}`,
                    ],
                  ] as const)
                : []),
              [
                'Branch operations measured',
                calls === null
                  ? NOT_RECORDED
                  : `${fmt(calls)} successful calls`,
              ],
              ...(worker
                ? ([
                    [
                      'Branch operations, worker time',
                      `${fixed(worker.branch_sec)} worker-sec`,
                    ],
                    [
                      'Data operations, worker time',
                      dataSec !== null
                        ? `${fixed(dataSec)} worker-sec`
                        : 'Not recorded in summary',
                    ],
                  ] as const)
                : []),
              ...(storage.measured
                ? ([
                    ['Storage scope (§4.3)', storage.scope ?? NOT_RECORDED],
                    [
                      'Storage before branch deletion',
                      formatBytes(storage.beforeDelete) ?? 'Not measured',
                    ],
                    [
                      evidence.status === 'completed'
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
              [
                'Unsupported operations',
                unsupported.length ? unsupported.join(', ') : 'None reported',
              ],
              ['Hardware', NOT_RECORDED],
              ['Database version', NOT_RECORDED],
              ['Engine revision', NOT_RECORDED],
            ]}
          />
          <div className="record-details">
            {table4 && (
              <Disclosure title="Recorded adapter support (8 branch ops)">
                <p className="fine">
                  N = Native, S = Simulated as declared by the adapter. Paper
                  Table 4 marks engines whose native primitive differs from §2.2
                  semantics with †.
                </p>
                <DetailTable
                  label="Recorded adapter support (N = Native, S = Simulated as declared by the adapter)"
                  className="ops-table"
                  head={['Operation', 'Recorded adapter support', 'Notes']}
                >
                  {table4.map((entry) => (
                    <tr key={entry.verb}>
                      <th scope="row">{entry.verb}</th>
                      <td>
                        {entry.code === 'N' || entry.code === 'S'
                          ? entry.code
                          : entry.label}
                      </td>
                      <td>{entry.note ?? '—'}</td>
                    </tr>
                  ))}
                </DetailTable>
              </Disclosure>
            )}
            <Disclosure
              title={`Why the leaderboard cannot verify it (${run.unverified.length})`}
            >
              <ul className="attempt-reasons">
                {run.unverified.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </Disclosure>
          </div>
          <div className="ev-source">
            <a
              className="link"
              href={run.source}
              target="_blank"
              rel="noopener"
            >
              Original engine summary JSON
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </div>
        </div>
      </div>
    </EvidenceDrawer>
  );
}
