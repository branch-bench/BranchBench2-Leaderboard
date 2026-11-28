import { Icon } from '../../components/icon';
import { MetaGrid } from '../../components/meta';
import { fixed, fmt } from '../../domain/format';
import { Disclosure } from './attempt';
import {
  branchCallCount,
  checkCounts,
  evidenceOutcome,
  PAPER_OUTCOMES,
  record,
  unsupportedOps,
} from './domain';
import { useCatalog } from './hooks';
import type { ArchiveRun } from './types';

const NOT_RECORDED = 'Not recorded';

const checksText = (run: ArchiveRun) => {
  const checks = checkCounts(run.evidence);
  return checks
    ? `${fmt(checks.passed)} of ${fmt(checks.checked)} passed`
    : NOT_RECORDED;
};

/** The evidence of one imported run: what its summary file holds, and what it does not. */
export function ArchiveEvidencePanel({
  run,
  onClose,
}: {
  run: ArchiveRun;
  onClose: () => void;
}) {
  const { workflow } = useCatalog(),
    evidence = run.evidence,
    setup = record(evidence.setup).setup_sec,
    calls = branchCallCount(evidence),
    unsupported = unsupportedOps(evidence);
  return (
    <section
      className="pair ev micro-evidence"
      aria-labelledby="archive-evidence-title"
    >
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
          <div className="reading">
            <span className="v">
              {fixed(run.elapsed_sec)}
              <span className="unit">s</span>
            </span>
            <span className="r">Recorded wall-clock elapsed time</span>
          </div>
          <MetaGrid
            className="facts"
            items={[
              [
                'Paper correctness (Table 5)',
                PAPER_OUTCOMES[evidenceOutcome(evidence)],
              ],
              ['Leaderboard verification', 'Not verified'],
              ['Invariant checks', checksText(run)],
              [
                'Branch operations measured',
                calls === null
                  ? NOT_RECORDED
                  : `${fmt(calls)} successful calls`,
              ],
              [
                'Setup time',
                typeof setup === 'number' ? `${fixed(setup)} s` : NOT_RECORDED,
              ],
              [
                'Mode',
                evidence.native_only === true
                  ? 'Native only'
                  : evidence.native_only === false
                    ? 'Simulation enabled'
                    : NOT_RECORDED,
              ],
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
    </section>
  );
}
