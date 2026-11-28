import { useApp } from '../../app/context';
import { DetailTable } from '../../components/detail-table';
import { EvidenceDrawer } from '../../components/evidence-drawer';
import { Icon } from '../../components/icon';
import { MetaGrid } from '../../components/meta';
import { StatusChip } from '../../components/status';
import { branchModeLabel, fixed, fmt, formatBytes } from '../../domain/format';
import { Disclosure } from './attempt';
import {
  branchCallCount,
  checkCounts,
  evidenceOutcome,
  evidenceWorkerTime,
  macroStorageEvidence,
  PAPER_OUTCOMES,
  paperOutcomeText,
  table4VerbSupport,
  unsupportedOps,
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
    calls = branchCallCount(evidence),
    unsupported = unsupportedOps(evidence),
    worker = evidenceWorkerTime(evidence),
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
    statusKind =
      outcome === 'invariant_failed'
        ? 'failed'
        : outcome === 'unsupported'
          ? 'unsupported'
          : outcome === 'timed_out'
            ? 'timed_out'
            : 'incomplete';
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
              <span className="n">
                Seed-data setup is neither timed nor reported (§4.1).
              </span>
            </div>
          ) : (
            <div className="reading">
              <span className="v">
                <span className="outcome-mark outcome-fail" aria-hidden="true">
                  ✗
                </span>{' '}
                <StatusChip kind={statusKind} word={PAPER_OUTCOMES[outcome]} />
              </span>
              <span className="r">
                Did not meet Table 5 correctness criteria.
              </span>
              <span className="n">
                Partial elapsed time is listed below and receives no rank.
              </span>
            </div>
          )}
          <MetaGrid
            className="facts"
            items={[
              ['Paper correctness (Table 5)', paperOutcomeText(outcome)],
              ['Leaderboard verification', 'Not verified'],
              ['Mode', branchModeLabel(evidence.native_only)],
              ...(otherModeLabel
                ? ([[otherModeLabel, otherModeValue]] as const)
                : []),
              ...(outcome !== 'met'
                ? ([
                    [
                      'Wall-clock elapsed, partial',
                      `${fixed(run.elapsed_sec)} s`,
                    ],
                  ] as const)
                : []),
              ['Invariant checks', checksText(run)],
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
                      `${fixed(worker.branch_sec)} worker-s`,
                    ],
                    [
                      'Data operations, worker time',
                      `${fixed(worker.data_sec)} worker-s`,
                    ],
                  ] as const)
                : []),
              ...(storage.measured
                ? ([
                    ['Storage scope (§4.3)', storage.scope ?? NOT_RECORDED],
                    ...(storage.beforeDelete !== null
                      ? ([
                          [
                            'Storage before branch deletion',
                            formatBytes(storage.beforeDelete) ?? 'Not measured',
                          ],
                        ] as const)
                      : []),
                    [
                      'Storage after workflow',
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
              <Disclosure title="Branch operation support (Table 4, 8 ops)">
                <DetailTable
                  label="Table 4 branch operation support"
                  className="ops-table"
                  head={['Operation', 'Support', 'Notes']}
                >
                  {table4.map((entry) => (
                    <tr key={entry.verb}>
                      <th scope="row">{entry.verb}</th>
                      <td>
                        {entry.code === 'N' || entry.code === 'S'
                          ? `${entry.code} (${entry.label})`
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
