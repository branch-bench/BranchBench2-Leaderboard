import { useApp } from '../../app/context';
import { ExcludedRuns } from '../../components/excluded';
import { STATUS_RULES } from './domain';

const CREDENTIAL_PATTERN = /credential|secret/i;

export function MacroMethodology() {
  const { bootstrap } = useApp(),
    excluded = bootstrap.macroExcluded.map((entry) => ({
      label: `${entry.system} / ${entry.source?.split('/').at(-1)}`,
      source: CREDENTIAL_PATTERN.test(entry.reason) ? undefined : entry.source,
      reason: entry.reason,
    }));
  return (
    <div id="macro-methodology">
      <details className="disclosure" id="macro-guide" open>
        <summary id="macro-guide-summary">
          How scenarios are timed and judged
        </summary>
        <div className="disclosure-body">
          <dl className="rule-list">
            <div>
              <dt>Wall-clock elapsed time</dt>
              <dd>
                Starts once the schema and seed data are in place. Stops when
                the last scenario step has finished and any background traffic
                has stopped. Seed-data setup is neither timed nor reported
                (§4.1).
              </dd>
            </div>
            <div>
              <dt>On the board</dt>
              <dd>
                A run starts only after validation: committed sources, all six
                scenarios, a runnable system and a free port. A finished run is
                shown only if it also validates: sources unchanged, server
                stopped, every database cleaned up and every attempt’s evidence
                readable. Excluded runs appear here with their reasons.
              </dd>
            </div>
            <div>
              <dt>Rank</dt>
              <dd>
                Correct runs (Table 5 ✓) rank by one scenario’s wall-clock
                elapsed time at a time. Compare systems on the same workload,
                execution mode, benchmark revision, runtime and hardware. Tied
                times share a rank. There is no overall score.
              </dd>
            </div>
            <div>
              <dt>Execution mode (§4.4, Table 4)</dt>
              <dd>
                Native only executes only the engine’s native primitives
                directly, which may report unsupported or fail correctness
                checks when native semantics differ from §2.2 (marked with † in
                paper Table 4). Simulation enabled allows the adapter to supply
                operation logic over the system’s own versioned read, snapshot,
                or clone without copying rows or state outside the database when
                native support is missing or has different semantics (Table 4).
                When a data source records only one execution mode, the
                unrecorded mode is labeled Not run without inferring native-only
                outcomes.
              </dd>
            </div>
            <div>
              <dt>Correctness (Table 5)</dt>
              <dd>
                A scenario run is correct (✓) when it completes with no
                unsupported operations, evaluates at least one invariant check,
                and has zero failed checks (runs with some checks marked not
                applicable still pass). Unsuccessful attempted runs display ✗
                alongside Failed, Unsupported, or Timed out. Unattempted Missing
                cells show neither ✓ nor ✗. Campaign-level integrity and
                database cleanup gate publication.
              </dd>
            </div>
            <div>
              <dt>Worker time (Figure 5)</dt>
              <dd>
                Wall-clock elapsed time is in seconds. Worker-seconds sum branch
                and data operation latencies across concurrent workers
                (excluding retry waits and S3/S4/S6 background spine traffic; S5
                data ops include spine traffic). Worker-seconds can exceed
                wall-clock seconds.
              </dd>
            </div>
            <div>
              <dt>Storage (§4.3)</dt>
              <dd>
                When post-setup storage is measured, evidence reports storage
                before and after branch deletion, after garbage collection (when
                supported), and the storage scope (database, server, or
                project). Otherwise storage is shown as Not measured. Storage
                taken after deleting the test database is never reported as
                branch-deletion storage.
              </dd>
            </div>
            <div>
              <dt>Hardware</dt>
              <dd>
                In the paper (§5.1), all systems except hosted Neon ran with the
                driver and database on separate c8i.4xlarge EC2 instances in
                us-east-1, while Neon ran as a hosted service in us-east-1.
                Results here come from the host named in the source selector. A
                BB2 archive preview uses recorded engine timings and correctness
                checks without verified hardware.
              </dd>
            </div>
            <div>
              <dt>Cell shading</dt>
              <dd>
                Deeper shading is closer to the fastest time in its column. Bold
                type marks the fastest time.
              </dd>
            </div>
          </dl>
          <dl className="status-rules" id="status-rules">
            <div>
              <dt>
                <span className="status-chip status-verified">
                  <span className="outcome-mark" aria-hidden="true">
                    ✓
                  </span>
                  <span className="status-word">Correct</span>
                </span>
              </dt>
              <dd>{STATUS_RULES.verified}</dd>
            </div>
            <div>
              <dt>
                <span className="status-chip status-failed">
                  <span
                    className="outcome-mark outcome-fail"
                    aria-hidden="true"
                  >
                    ✗
                  </span>
                  <span className="status-word">Failed</span>
                </span>
              </dt>
              <dd>{STATUS_RULES.failed}</dd>
            </div>
            <div>
              <dt>
                <span className="status-chip status-unsupported">
                  <span
                    className="outcome-mark outcome-fail"
                    aria-hidden="true"
                  >
                    ✗
                  </span>
                  <span className="status-word">Unsupported</span>
                </span>
              </dt>
              <dd>{STATUS_RULES.unsupported}</dd>
            </div>
            <div>
              <dt>
                <span className="status-chip status-timed_out">
                  <span
                    className="outcome-mark outcome-fail"
                    aria-hidden="true"
                  >
                    ✗
                  </span>
                  <span className="status-word">Timed out</span>
                </span>
              </dt>
              <dd>{STATUS_RULES.timed_out}</dd>
            </div>
            <div>
              <dt>
                <span className="status-chip status-not_applicable">
                  <span aria-hidden="true">—</span>
                  <span className="status-word">Missing</span>
                </span>
              </dt>
              <dd>{STATUS_RULES.missing}</dd>
            </div>
          </dl>
          {bootstrap.phase === 'local' && (
            <p className="fine">
              <a
                className="text-link"
                id="doc-macro"
                href="architecture.html#what-we-test"
              >
                Suites and cohorts
              </a>
            </p>
          )}
        </div>
      </details>
      <div id="macro-excluded">
        <ExcludedRuns
          id="macro-excluded-panel"
          summary="Runs not on the board"
          entries={excluded}
          linked={bootstrap.phase === 'local'}
        />
      </div>
    </div>
  );
}
