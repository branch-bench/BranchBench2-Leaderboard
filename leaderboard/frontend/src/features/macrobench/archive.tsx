import { useApp } from '../../app/context';
import { Icon } from '../../components/icon';
import { MetaGrid } from '../../components/meta';
import { ScrollRegion } from '../../components/scroll-region';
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
import type { ArchiveRun, WorkflowKey } from './types';

const NOT_RECORDED = 'Not recorded';
const runKey = (run: ArchiveRun) => run.source;
const cellId = (run: ArchiveRun) =>
  `archive-cell-${encodeURIComponent(run.source)}`;

/** One row per system of one archive, with its runs by workflow. */
function archiveRows(runs: readonly ArchiveRun[]) {
  const rows = new Map<
    string,
    { archive: string; system: string; runs: Map<WorkflowKey, ArchiveRun> }
  >();
  for (const run of runs) {
    const key = `${run.archive}\u0000${run.system}`;
    if (!rows.has(key))
      rows.set(key, {
        archive: run.archive,
        system: run.system,
        runs: new Map(),
      });
    rows.get(key)!.runs.set(run.scenario, run);
  }
  return [...rows.values()].sort(
    (a, b) =>
      a.archive.localeCompare(b.archive) || a.system.localeCompare(b.system),
  );
}

const checksText = (run: ArchiveRun) => {
  const checks = checkCounts(run.evidence);
  return checks
    ? `${fmt(checks.passed)} of ${fmt(checks.checked)} passed`
    : NOT_RECORDED;
};

/** The evidence of one imported run: what its summary file holds, and what it does not. */
function ArchiveEvidencePanel({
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
              {workflow(run.scenario).name}, imported run of {run.archive}
            </p>
          </div>
          <div className="reading">
            <span className="v">
              {fixed(run.elapsed_sec)}
              <span className="unit">s</span>
            </span>
            <span className="r">
              Wall-clock elapsed time, as the engine recorded it. It has no
              rank.
            </span>
            <span className="n">
              Historical evidence. The leaderboard did not run or verify this
              run.
            </span>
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

/**
 * Imported engine runs in a table of their own, below the leaderboard. The runs have no recorded hardware, so the
 * table has no rank, no shading and no host: it shows each run as its file records it. The view owns the open run,
 * because the page shows one evidence sidebar at a time.
 */
export function HistoricalArchive({
  selection,
  onOpen: open,
  onClose: close,
}: {
  selection: ArchiveRun | null;
  onOpen: (run: ArchiveRun, opener: HTMLButtonElement) => void;
  onClose: () => void;
}) {
  const { bootstrap } = useApp(),
    { keys, workflow } = useCatalog(),
    rows = archiveRows(bootstrap.macroArchive);
  if (!rows.length) return null;
  const modes = new Set(
    bootstrap.macroArchive.map((run) => run.evidence.native_only),
  );
  return (
    <section className="macro-archive" id="macro-archive">
      <div className="t-head">
        <h2 id="macro-archive-title">Imported engine runs</h2>
        <p>
          Historical evidence, apart from the leaderboard. These runs did not go
          through the leaderboard runner, so the leaderboard has not verified
          them and they have no rank. Their files record no hardware, database
          version or engine revision.
          {modes.size === 1 && modes.has(false)
            ? ' Every run is in simulation mode.'
            : ''}
        </p>
      </div>
      <ScrollRegion
        label="Imported engine runs: elapsed seconds and invariant result"
        remember={{ group: 'macro-archive', key: 'runs' }}
      >
        <table className="archive-t" aria-labelledby="macro-archive-title">
          <thead>
            <tr>
              <th scope="col" className="sys">
                System
              </th>
              {keys.map((key) => (
                <th scope="col" key={key}>
                  {workflow(key).head.join(' ')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.archive}-${row.system}`}>
                <th scope="row" className="sys">
                  {row.system}
                  <small>{row.archive}</small>
                </th>
                {keys.map((key) => {
                  const run = row.runs.get(key);
                  if (!run)
                    return (
                      <td key={key} className="missing">
                        <span aria-label="Not recorded">—</span>
                      </td>
                    );
                  const outcome = evidenceOutcome(run.evidence);
                  return (
                    <td key={key}>
                      <button
                        type="button"
                        id={cellId(run)}
                        className={`archive-cell${selection && runKey(selection) === runKey(run) ? ' sel' : ''}`}
                        aria-expanded={
                          (selection !== null &&
                            runKey(selection) === runKey(run)) ||
                          undefined
                        }
                        onClick={(event) => open(run, event.currentTarget)}
                      >
                        <span className="sr-only">
                          {run.system}, {workflow(key).name}:{' '}
                        </span>
                        <strong>
                          {fixed(run.elapsed_sec)} <span>s</span>
                        </strong>{' '}
                        <small className={outcome === 'met' ? '' : 'warn'}>
                          {outcome === 'met'
                            ? checksText(run)
                            : `${PAPER_OUTCOMES[outcome]}: ${checksText(run)}`}
                        </small>
                        <span className="sr-only">
                          (imported run without rank)
                        </span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      {selection && <ArchiveEvidencePanel run={selection} onClose={close} />}
    </section>
  );
}
