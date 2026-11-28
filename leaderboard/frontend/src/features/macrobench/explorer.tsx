import { clsx } from 'clsx';
import { useApp } from '../../app/context';
import { seconds } from '../../domain/format';
import { BranchDiagram } from './diagram';
import { DRIVER_TERMS } from './definitions';
import { completion, groupStats, outcomeLabel } from './domain';
import { useCatalog, useMacroSelection } from './hooks';

/** Every workflow with its animated branch history, its operations and the completion times on the selected host. */
export function WorkflowExplorer() {
  const { state, dispatch, navigate } = useApp(),
    { keys, workflow, scenarioId } = useCatalog(),
    key = state.macro.workflow,
    current = workflow(key),
    selection = useMacroSelection(),
    group = selection.group.rows.length ? selection.group : null;
  const timed = group ? groupStats(group.rows, key).timed : [],
    maximum = timed.at(-1)?.time ?? 0,
    compared = timed.length >= 2;
  return (
    <section
      className="explorer-section"
      id="workflows"
      aria-labelledby="workflows-title"
    >
      <div className="section-head">
        <h2 id="workflows-title" tabIndex={-1}>
          The scenarios
        </h2>
        <p>
          Seeded drivers replay each agent scenario against a branching
          database. Pick one to watch its branch history.
        </p>
      </div>
      <div className="explorer">
        <div
          className="explorer-list"
          id="selectors-workflow"
          role="group"
          aria-label="Workflow"
        >
          {keys.map((value) => (
            <button
              key={value}
              type="button"
              className={clsx(
                'selector explorer-option',
                key === value && 'selector-active',
              )}
              id={`workflow-${value}`}
              aria-pressed={key === value}
              onClick={() => {
                dispatch({ type: 'explore', workflow: value });
                navigate(
                  `#workflows?workflow=${value}&host=${encodeURIComponent(state.host)}`,
                );
              }}
            >
              <span className="explorer-option-name">
                {workflow(value).name}
              </span>{' '}
              <span className="explorer-option-id">{scenarioId(value)}</span>
            </button>
          ))}
        </div>
        <article className="explorer-stage" aria-labelledby="workflow-name">
          <div className="stage-head">
            <h2 id="workflow-name">{current.name}</h2>
            <span className="stage-id" id="workflow-id">
              {scenarioId(key)}
            </span>
          </div>
          <p
            className="stage-caption"
            id="workflow-caption"
            hidden={!current.caption}
          >
            {current.caption}
          </p>
          <div className="stage-figure scene" id="workflow-scene">
            {current.diagram ? (
              <BranchDiagram
                spec={current.diagram}
                name={current.name}
                description={current.alt}
                showLegend
                stepwise
              />
            ) : (
              <p className="diagram-missing">
                Diagram not available. See the attempt details.
              </p>
            )}
          </div>
          {(current.steps.length > 0 ||
            current.story ||
            current.settings.length > 0) && (
            <div className="stage-explanation">
              {current.steps.length > 0 && (
                <section aria-labelledby={`workflow-procedure-${key}`}>
                  <h3 id={`workflow-procedure-${key}`}>Branching operations</h3>
                  <ol className="workflow-detail-steps">
                    {current.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                </section>
              )}
              {current.story && (
                <section aria-labelledby={`workflow-example-${key}`}>
                  <h3 id={`workflow-example-${key}`}>Example</h3>
                  <p>{current.story}</p>
                </section>
              )}
              {current.settings.length > 0 && (
                <section aria-labelledby={`workflow-settings-${key}`}>
                  <h3 id={`workflow-settings-${key}`}>Driver settings</h3>
                  <dl className="driver-settings">
                    {current.settings.map(([term, value]) => (
                      <div key={term}>
                        <dt>{term}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <dl className="driver-terms">
                    {[...current.terms, ...DRIVER_TERMS].map(
                      ([term, description]) => (
                        <div key={term}>
                          <dt>{term}</dt>
                          <dd>{description}</dd>
                        </div>
                      ),
                    )}
                  </dl>
                </section>
              )}
            </div>
          )}
          <div className="stage-facts">
            <div id="workflow-ops-block" hidden={!current.ops.length}>
              <h3>Operations</h3>
              <ul className="op-chips" id="workflow-ops">
                {current.ops.map((operation) => (
                  <li key={operation}>{operation}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3>Wall-clock elapsed time</h3>
              <div id="workflow-results">
                {group ? (
                  <div className="duration-comparison">
                    <ol
                      className="result-bars"
                      aria-label={`${current.name}: wall-clock elapsed time per system. Shorter duration is faster.`}
                    >
                      {timed.map(({ campaign, time }) => (
                        <li key={campaign.campaign_id}>
                          <span className="result-name">{campaign.system}</span>
                          {compared && maximum > 0 ? (
                            <span className="duration-track" aria-hidden="true">
                              <span
                                className="duration-fill"
                                style={{ width: `${(time / maximum) * 100}%` }}
                              />
                            </span>
                          ) : (
                            <span />
                          )}
                          <span className="metric-value">{seconds(time)}</span>
                          {compared && time === timed[0]?.time && (
                            <span className="duration-fastest">Fastest</span>
                          )}
                        </li>
                      ))}
                      {group.rows
                        .filter(
                          (campaign) => completion(campaign, key) === null,
                        )
                        .map((campaign) => (
                          <li key={campaign.campaign_id}>
                            <span className="result-name">
                              {campaign.system}
                            </span>
                            <span />
                            <span className="cell-missing rank-status">
                              <span
                                className="outcome-mark outcome-fail"
                                aria-hidden="true"
                              >
                                ✗
                              </span>{' '}
                              {outcomeLabel(campaign.attempts[key])}
                            </span>
                          </li>
                        ))}
                    </ol>
                    <p className="fine">
                      Lower is faster, {group.rows[0]?.environment?.cpu},{' '}
                      {group.rows[0]?.machine}
                    </p>
                  </div>
                ) : (
                  <p className="fine">No results yet.</p>
                )}
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
