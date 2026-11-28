import { useApp } from '../../app/context';
import { ExcludedRuns } from '../../components/excluded';
import { BRANCH_OPERATIONS } from './operations';

export function MicroMethodology() {
  const { bootstrap } = useApp();
  return (
    <>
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
              After warm-up, the driver issues calls of one operation type from
              one client (§4.2). The concurrent delete condition is the
              exception: each timed run deletes several branches at once, one
              client per branch, and reports the whole batch’s wall-clock time
              (Figure 4).
            </dd>
          </div>
          <div>
            <dt>Reported result</dt>
            <dd>
              The heatmap defaults to median latency. Mean uses the same
              successful timed repetitions from one record. Storage change stays
              the signed median. The default is 3 untimed warm-ups and 10 timed
              repetitions. The evidence shows the recorded counts.
            </dd>
          </div>
          <div>
            <dt>Comparison</dt>
            <dd>
              One condition varies at a time (§5.3). The data size sweep uses 1,
              2, 4, and 8 warehouses. Other axes use one warehouse. Color scales
              are separate for each condition and operation mode.
            </dd>
          </div>
          <div>
            <dt>Storage change</dt>
            <dd>
              Storage is read at the filesystem’s block resolution, so a small
              write can read as 0 B. A cell without a storage measurement says
              “Not measured”. It is never shown as zero.
            </dd>
          </div>
          <div>
            <dt>Grid coverage</dt>
            <dd>
              The paper reports 20 operation–condition pairs and the concurrent
              delete of Figure 4. The engine declares one more axis, live
              branches for delete, which the table marks as additional. This
              mapping is a working interpretation, because Appendix D is not
              available here. A dash marks a condition without a record.
            </dd>
          </div>
          <div>
            <dt>Hardware</dt>
            <dd>
              The paper ran the driver and each database on separate c8i.4xlarge
              instances. Results here come from the host named in the hardware
              selector. They are new measurements with the paper’s metrics, not
              the paper’s numbers.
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
      {(bootstrap.dataOps.length > 0 ||
        bootstrap.dataOpsExcluded.length > 0) && (
        <section className="paper-micro" id="dataops-methodology">
          <h2>Point and range reads and updates</h2>
          <dl className="rule-list">
            <div>
              <dt>Status</dt>
              <dd>
                An extension lane. The paper defines the protocol (§4.2) and
                publishes no point or range results, so these numbers have no
                paper counterpart.
              </dd>
            </div>
            <div>
              <dt>Workload</dt>
              <dd>
                Point read, range read, point update and range update on one
                table of the engine’s bundled CH-benCHmark sample. Each call is
                one statement on a random key or key range.
              </dd>
            </div>
            <div>
              <dt>Latency</dt>
              <dd>The median latency of the successful calls of one client.</dd>
            </div>
            <div>
              <dt>Throughput</dt>
              <dd>
                Successful calls divided by the wall-clock seconds of the timed
                interval, from the moment every client starts to the moment the
                last client finishes. Summed call latencies are not the
                denominator: with overlapping clients they add up to several
                times the wall-clock time.
              </dd>
            </div>
            <div>
              <dt>Failed calls</dt>
              <dd>
                A failed call is counted and shown. It does not count toward
                throughput.
              </dd>
            </div>
          </dl>
          <ExcludedRuns
            id="dataops-excluded-panel"
            summary="Data-operation runs without a result"
            linked={bootstrap.phase !== 'prod'}
            entries={bootstrap.dataOpsExcluded.map((entry) => ({
              label: entry.system ?? entry.source ?? 'Data operations',
              source: entry.source,
              reason: entry.reason,
            }))}
          />
        </section>
      )}
    </>
  );
}
