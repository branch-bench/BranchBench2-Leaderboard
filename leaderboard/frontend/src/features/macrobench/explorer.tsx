import { clsx } from 'clsx';
import { useApp } from '../../app/context';
import { routeHash } from '../../app/routes';
import { OutcomeMark } from '../../components/status';
import {
  branchModeLabel,
  presetLabel,
  seconds,
  systemLabel,
} from '../../domain/format';
import { archiveOptions, archiveRows } from './archive-model';
import { tableRowId } from './board';
import { BranchDiagram } from './diagram';
import { DRIVER_TERMS } from './definitions';
import {
  groupStats,
  record,
  timetableSeconds,
  timetableStatus,
} from './domain';
import { useCatalog, useMacroSelection } from './hooks';
import type { Attempt, TimetableRow, WorkflowKey } from './types';

function effectiveScenarioParams(
  effective: Attempt['effective'],
  key: WorkflowKey,
): readonly string[] {
  const root = record(effective);
  const params: string[] = [];
  const schema = record(root.schema);
  if (typeof schema.scale_factor === 'number')
    params.push(`W = ${schema.scale_factor}`);
  const scenario = record(record(root.workload)[key]);
  for (const [name, value] of Object.entries(scenario)) {
    if (
      typeof value === 'number' ||
      typeof value === 'string' ||
      typeof value === 'boolean'
    ) {
      params.push(`${name} = ${String(value)}`);
    }
  }
  return params;
}

/** Every workflow with its animated branch history, its operations and the completion times on the active source. */
export function WorkflowExplorer() {
  const { bootstrap, state, dispatch, navigate } = useApp(),
    { keys, workflow, scenarioId } = useCatalog(),
    key = state.macro.workflow,
    current = workflow(key),
    preview = archiveOptions(bootstrap).find(
      (option) => option.value === state.macro.archive,
    ),
    selection = useMacroSelection(),
    group = !preview && selection.group.rows.length ? selection.group : null,
    rows: readonly TimetableRow[] = preview
      ? archiveRows(bootstrap.macroArchive, preview.value)
      : (group?.rows ?? []);
  const timed = rows.length ? groupStats(rows, key).timed : [],
    untimed = rows.filter(
      (row) =>
        timetableSeconds(row, key) === null &&
        timetableStatus(row, key) !== null,
    ),
    maximum = timed.at(-1)?.time ?? 0,
    compared = timed.length >= 2,
    preset = group?.rows[0]?.preset ?? null,
    presetText = preset ? presetLabel(preset) : null,
    effectiveParams =
      preset && preset !== 'full'
        ? effectiveScenarioParams(group?.rows[0]?.attempts[key]?.effective, key)
        : [];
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
                  routeHash(
                    { ...state, macro: { ...state.macro, workflow: value } },
                    bootstrap,
                    '#workflows',
                  ),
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
                  <h3 id={`workflow-settings-${key}`}>
                    Standard driver settings (W = 1, branch and data intensities
                    = 1)
                  </h3>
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
                {presetText && group && (
                  <p className="fine">
                    Workload: <strong>{presetText}</strong> ·{' '}
                    {branchModeLabel(group.nativeOnly)}.
                    {preset !== 'full' &&
                      ` Measured times used the ${presetText.toLowerCase()} rather than standard driver settings.`}
                  </p>
                )}
                {effectiveParams.length > 0 && (
                  <p className="fine">
                    Effective parameters: {effectiveParams.join(', ')}.
                  </p>
                )}
                {timed.length > 0 || untimed.length > 0 ? (
                  <div className="duration-comparison">
                    <ol
                      className="result-bars"
                      aria-label={`${current.name}: wall-clock elapsed time per system. Shorter duration is faster.`}
                    >
                      {timed.map(({ campaign, time }) => (
                        <li key={tableRowId(campaign)}>
                          <span className="result-name">
                            {systemLabel(campaign, [
                              ...timed.map((item) => item.campaign),
                              ...untimed,
                            ])}
                          </span>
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
                      {untimed.map((row) => (
                        <li key={tableRowId(row)}>
                          <span className="result-name">
                            {systemLabel(row, [
                              ...timed.map((item) => item.campaign),
                              ...untimed,
                            ])}
                          </span>
                          <span />
                          <span className="cell-missing rank-status">
                            <OutcomeMark /> {timetableStatus(row, key)?.label}
                          </span>
                        </li>
                      ))}
                    </ol>
                    <p className="fine">
                      {preview
                        ? `Lower is faster · BB2 archive ${preview.archive} (${preview.mode}) · Hardware not recorded.`
                        : `Lower is faster, ${group?.rows[0]?.environment?.cpu}, ${group?.rows[0]?.machine}`}
                    </p>
                  </div>
                ) : (
                  <p className="fine">
                    {preview
                      ? `No recorded runs for this scenario in BB2 archive ${preview.archive} (${preview.mode}).`
                      : 'No results yet.'}
                  </p>
                )}
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
