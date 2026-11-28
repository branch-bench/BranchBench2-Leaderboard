import { useApp } from '../../app/context';
import { DetailTable } from '../../components/detail-table';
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
import { branchModeLabel, fixed, fmt } from '../../domain/format';
import type { MacroStatusKind } from '../../domain/status';
import {
  branchCallCount,
  checkCounts,
  checkResults,
  evidenceOutcome,
  evidenceWorkerTime,
  PAPER_OUTCOMES,
  paperOutcomeText,
  scenarioDataWorkerSec,
  storageFacts,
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
    otherModeLabel = nativeOnly === null ? null : branchModeLabel(!nativeOnly),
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
      <EvidenceHead
        titleId="archive-evidence-title"
        title={run.system}
        onClose={onClose}
      >
        {workflow(run.scenario).name} · BB2 archive {run.archive}
      </EvidenceHead>
      {outcome === 'met' ? (
        <EvidenceReading summary="Recorded wall-clock elapsed time">
          <ReadingValue value={fixed(run.elapsed_sec)} unit="s" />
        </EvidenceReading>
      ) : (
        <EvidenceReading summary="Did not meet correctness criteria.">
          <OutcomeChip kind={statusKind} word={PAPER_OUTCOMES[outcome]} />
        </EvidenceReading>
      )}
      <MetaGrid
        className="facts"
        items={[
          ['Correctness', paperOutcomeText(outcome)],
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
            calls === null ? NOT_RECORDED : `${fmt(calls)} successful calls`,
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
          ...storageFacts(evidence),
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
              N = Native, S = Simulated as declared by the adapter. Engines
              whose native primitive differs from the benchmark’s operation
              semantics are marked with †.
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
      <EvidenceSource href={run.source}>
        Original engine summary JSON
      </EvidenceSource>
    </EvidenceDrawer>
  );
}
