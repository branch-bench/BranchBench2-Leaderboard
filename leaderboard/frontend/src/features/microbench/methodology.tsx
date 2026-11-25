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
          <dt>Data operations</dt>
          <dd>
            <code>exec</code> executes an ordered list of statements within or
            across branches (§2.2).
          </dd>
        </div>
        <div>
          <dt>Branching operation costs</dt>
          <dd>
            Setup builds the branch history and seeds the data before timing
            begins. After warmup, each experiment measures a single operation
            type (§4.2).
          </dd>
        </div>
        <div>
          <dt>Median latency</dt>
          <dd>
            The median duration of the successful timed repetitions at one
            condition. For concurrent deletion, latency measures the batch’s
            wall-clock elapsed time (§5.3).
          </dd>
        </div>
        <div>
          <dt>Storage overhead</dt>
          <dd>
            The median change in storage, in bytes, for the measured
            repetitions. A negative value means storage was freed.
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
