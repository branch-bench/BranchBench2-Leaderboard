import { useApp } from '../../app/context';
import { ExcludedRuns } from '../../components/excluded';
import { StatusChip } from '../../components/status';
import { STATUS_RULES } from './domain';
import { OUTCOME_STATUSES } from './types';

export function MacroMethodology() {
  const { bootstrap } = useApp(),
    excluded = [
      ...bootstrap.macroExcluded.map((entry) => ({
        label: `${entry.system} / ${entry.source?.split('/').at(-1)}`,
        source: entry.source,
        reason: entry.reason,
      })),
      ...bootstrap.verbsExcluded.map((entry) => ({
        label: `verbs / ${entry.source}`,
        source: entry.source,
        reason: entry.reason,
      })),
    ];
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
                By one workflow’s completion time at a time, among systems run
                with the same workload, operation mode (native-only or
                simulation enabled), benchmark revision, runtime and machine.
                Tied times share a rank. There is no overall score.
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
