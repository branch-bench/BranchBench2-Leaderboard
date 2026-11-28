import { useApp } from '../../app/context';
import { ExcludedRuns } from '../../components/excluded';
import { StatusChip } from '../../components/status';
import { STATUS_RULES } from './domain';
import { OUTCOME_STATUSES } from './types';

export function MacroMethodology() {
  const { bootstrap } = useApp(),
    excluded = bootstrap.macroExcluded.map((entry) => ({
      label: `${entry.system} / ${entry.source?.split('/').at(-1)}`,
      source: entry.source,
      reason: entry.reason,
    }));
  return (
    <div id="macro-methodology">
      <details className="disclosure" id="macro-guide" open>
        <summary id="macro-guide-summary">
          How workflows are timed and judged
        </summary>
        <div className="disclosure-body">
          <dl className="rule-list">
            <div>
              <dt>Completion time</dt>
              <dd>
                Starts once the schema and seed data are in place. Stops when
                the last workflow step has finished and any background traffic
                has stopped. Seed-data setup is neither timed nor reported
                (§4.1).
              </dd>
            </div>
            <div>
              <dt>On the board</dt>
              <dd>
                A run starts only after validation: committed sources, all six
                workflows, a runnable system and a free port. A finished run is
                shown only if it also validates: sources unchanged, server
                stopped, every database cleaned up and every attempt’s evidence
                readable. Excluded runs appear here with their reasons.
              </dd>
            </div>
            <div>
              <dt>Rank</dt>
              <dd>
                Verified correct results (Table 5 ✓) rank by one workflow’s
                completion time at a time. Compare systems on the same workload,
                execution mode, benchmark revision, runtime and hardware. Tied
                times share a rank. There is no overall score.
              </dd>
            </div>
            <div>
              <dt>Execution mode (§4.4, Table 4)</dt>
              <dd>
                Native only restricts each system to operations the database
                performs natively with §2.2 semantics. Simulation enabled allows
                the adapter to supply operation logic over the system’s own
                versioned read, snapshot, or clone without copying rows or state
                outside the database when native support is missing or has
                different semantics (Table 4). When a data source records only
                one execution mode, the unrecorded mode is labeled Not run
                without inferring native-only outcomes.
              </dd>
            </div>
            <div>
              <dt>Correctness (Table 5)</dt>
              <dd>
                A scenario run is correct (✓) if it completes (status ==
                "completed"), reports no unsupported operation, and passes every
                evaluated invariant check (failed == 0, including runs where
                some invariants are recorded as not applicable). Unsuccessful
                attempted runs display ✗ alongside Failed, Unsupported, or Timed
                out. Unattempted Missing cells show neither ✓ nor ✗.
                Campaign-level integrity and database cleanup gate publication.
              </dd>
            </div>
            <div>
              <dt>Worker time (Figure 5)</dt>
              <dd>
                Completion time is wall-clock seconds. Branch and data operation
                times are worker-seconds: summed non-EXEC, non-invariant,
                non-retry-wait operation latencies across concurrent workers.
                Background spine traffic is excluded in S3, S4, and S6, while S5
                data ops include S5 non-EXEC spine production statement
                latencies. Worker-seconds can exceed wall-clock seconds.
              </dd>
            </div>
            <div>
              <dt>Storage (§4.3)</dt>
              <dd>
                When after_setup &gt; 0, evidence reports storage after the
                scenario deletes its branches (after_workflow), after garbage
                collection (after_gc) only when GC status is OK, and the storage
                scope (database, server, or project). When after_setup == 0 or
                absent, storage is shown as Not measured. Post-delete_database
                after_cleanup: 0 is never reported as branch-deletion storage.
              </dd>
            </div>
            <div>
              <dt>Hardware</dt>
              <dd>
                The paper ran the driver and each database on separate
                c8i.4xlarge instances. Results here come from the host named in
                the source selector. A BB2 archive preview uses recorded engine
                timings and correctness checks without verified hardware.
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
            {OUTCOME_STATUSES.map((status) => (
              <div key={status}>
                <dt>
                  <StatusChip kind={status} />
                </dt>
                <dd>{STATUS_RULES[status]}</dd>
              </div>
            ))}
            <div>
              <dt>
                <StatusChip kind="unranked" />
              </dt>
              <dd>
                The attempt met the paper’s correctness criteria. The
                leaderboard’s stricter verification rejected it, so it has no
                time.
              </dd>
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
          linked={bootstrap.phase !== 'prod'}
        />
      </div>
    </div>
  );
}
