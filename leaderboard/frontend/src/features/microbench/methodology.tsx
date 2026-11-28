import { useApp } from '../../app/context';
import { ExcludedRuns } from '../../components/excluded';
import type { ExcludedRecord } from '../../data/types';
import { BRANCH_OPERATIONS } from './operations';

const SENSITIVE_REASON = /credential|secret/i;

export const sanitizeExcludedEntries = (
  entries: readonly ExcludedRecord[],
  fallbackLabel: string,
) =>
  entries.map((entry) => {
    const sensitive = SENSITIVE_REASON.test(entry.reason);
    return {
      label:
        entry.system ??
        (sensitive ? fallbackLabel : (entry.source ?? fallbackLabel)),
      source: sensitive ? undefined : entry.source,
      reason: entry.reason,
    };
  });

export function MicroMethodology() {
  const { bootstrap } = useApp();
  const localPhase = bootstrap.phase === 'local';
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
              successful timed repetitions from one record. Storage overhead
              stays the signed median. The default is 3 untimed warm-ups and 10
              timed repetitions. The evidence shows the recorded counts.
            </dd>
          </div>
          <div>
            <dt>Comparison</dt>
            <dd>
              One condition varies at a time (§5.3). The data size sweep uses{' '}
              <code>W = 1, 2, 4, 8</code> CH-benCHmark warehouses. Other
              conditions run at <code>W = 1</code>. Color scales are separate
              for each condition, execution mode (Native only and Simulation
              enabled), and repetition protocol.
            </dd>
          </div>
          <div>
            <dt>Execution mode</dt>
            <dd>
              Native only runs only operations that the database performs
              natively with §2.2 semantics. Under Simulation enabled (§4.4), the
              adapter supplies operation logic over the system’s own versioned
              read, snapshot, or clone without copying rows or state outside the
              database.
            </dd>
          </div>
          <div>
            <dt>Storage overhead</dt>
            <dd>
              Immediate storage overhead is read outside the latency timer at
              the filesystem’s 4 KB block resolution (§5.3), so a small write
              can read as 0 B when post-setup storage is measured. A record
              without valid storage instrumentation or a cell without a storage
              reading says “Not measured”. It is never shown as zero. Scopes may
              be database, server, or project.
            </dd>
          </div>
          <div>
            <dt>Grid coverage</dt>
            <dd>
              The heatmap covers the paper’s 20 single-client
              operation–condition pairs plus Figure 4’s concurrent delete,
              matching the paper’s appendix grid. Extra diagnostic conditions
              outside the paper’s grid are excluded from the heatmap and
              figures. A dash marks a condition without a record.
            </dd>
          </div>
          <div>
            <dt>Paper figures</dt>
            <dd>
              Figure 3 plots median latency against signed median immediate
              storage overhead (omitting unmeasured storage points) across the
              six highlighted pairs or any of the 20 single-client pairs. Figure
              4 plots median batch wall-clock elapsed time against concurrent
              deletes <code>k = 1, 2, 4, 8, 16, 32</code>. Both figures remain
              locked to Median even when the heatmap switches to Mean.
            </dd>
          </div>
          <div>
            <dt>Hardware</dt>
            <dd>
              In the paper (§5.1), the driver and every self-hosted database ran
              on separate <code>c8i.4xlarge</code> EC2 instances, while Neon ran
              as a hosted service in <code>us-east-1</code>. Results here come
              from the host named in the hardware selector. They are new
              measurements with the paper’s metrics, not the paper’s numbers.
            </dd>
          </div>
        </dl>
        <ExcludedRuns
          id="micro-excluded-panel"
          summary="Runs without a result"
          linked={localPhase}
          entries={sanitizeExcludedEntries(
            bootstrap.verbsExcluded,
            'Microbenchmark',
          )}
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
              <dd>
                Median (default) or mean latency of the successful timed calls
                from one client.
              </dd>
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
            linked={localPhase}
            entries={sanitizeExcludedEntries(
              bootstrap.dataOpsExcluded,
              'Data operations',
            )}
          />
        </section>
      )}
    </>
  );
}
