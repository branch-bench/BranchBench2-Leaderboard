import { useApp } from '../../app/context';
import { ExcludedRuns } from '../../components/excluded';
import { BRANCH_OPERATIONS } from './operations';

export function MicroMethodology() {
  const { bootstrap } = useApp();
  return (
    <section className="paper-micro" id="micro-methodology">
      <h2>Microbenchmark</h2>
      <dl className="rule-list">
        <div>
          <dt>Branch operations</dt>
          <dd>{BRANCH_OPERATIONS.join(', ')}.</dd>
        </div>
        <div>
          <dt>Untimed setup</dt>
          <dd>
            Setup builds a branch history of the specified size and shape and
            populates it with seed data (§4.2).
          </dd>
        </div>
        <div>
          <dt>Timed phase</dt>
          <dd>
            After warmup, the driver issues calls of one operation type. The
            latency experiment is single-threaded (§4.2).
          </dd>
        </div>
        <div>
          <dt>Reported result</dt>
          <dd>
            Each operation reports median latency and storage overhead over 10
            runs. One condition varies at a time (§5.3).
          </dd>
        </div>
      </dl>
      <ExcludedRuns
        id="micro-excluded-panel"
        summary="Runs without a result"
        linked={bootstrap.phase !== 'prod'}
        entries={bootstrap.verbsExcluded.map((entry) => ({
          label: entry.system ?? entry.source ?? 'Microbenchmark',
          source: entry.source,
          reason: entry.reason,
        }))}
      />
    </section>
  );
}
