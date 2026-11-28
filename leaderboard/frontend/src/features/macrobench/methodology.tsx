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
                has stopped. Setup and database cleanup are recorded separately.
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
                Verified results rank by one workflow’s completion time at a
                time. Compare systems on the same workload, operation mode,
                benchmark revision, runtime and hardware. Tied times share a
                rank. There is no overall score.
              </dd>
            </div>
            <div>
              <dt>Operation mode</dt>
              <dd>
                Branch fallbacks allowed means the engine may compose commands
                on the real database when it has no native operation. Native
                only disables those fallbacks.
              </dd>
            </div>
            <div>
              <dt>Two outcomes</dt>
              <dd>
                The paper counts a run as correct when it completes, reports no
                unsupported operation and passes every invariant check (Table
                5). The leaderboard also requires agreeing work counts, no
                unexplained failed operation and readable evidence. An attempt
                that meets the paper’s criteria and fails the leaderboard’s is
                Unranked: it has no completion-time rank, and its recorded
                reason is not a failed invariant.
              </dd>
            </div>
            <div>
              <dt>Worker time</dt>
              <dd>
                Completion time is wall-clock seconds. Branch and data operation
                times are worker-seconds: the summed latency of the agents’
                operations across concurrent agents, without spine traffic or
                retry waits. They can exceed wall-clock seconds.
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
