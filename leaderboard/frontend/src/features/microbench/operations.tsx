import { Fragment, useMemo } from 'react';
import { useApp } from '../../app/context';
import { boardHash } from '../../app/routes';
import { Scene } from '../../components/scene';
import { fmt, plural } from '../../domain/format';
import { measurementRows } from './domain';
import { operationGuide } from './guides';
import { operationScenes } from './scenes';

export function OperationExplorer() {
  const { bootstrap, state, update } = useApp(),
    suite = bootstrap.suite;
  const rows = useMemo(
    () => measurementRows(suite, state.mode),
    [suite, state.mode],
  );
  const scenes = useMemo(() => operationScenes(suite), [suite]);
  const groups = [
    { title: 'Branching', rows: rows.slice(0, 3) },
    { title: 'Reads & writes', rows: rows.slice(3, suite.rows.length) },
    { title: 'Setup', rows: rows.slice(suite.rows.length) },
  ];
  const row = rows.find((item) => item.op === state.op) ?? rows[0],
    guide = operationGuide(suite, row);
  const isData = groups[1].rows.includes(row),
    isProvision = row.op === 'provision';
  const facts: readonly (readonly [string, string])[] = row.batch
    ? [
        ['Batch size', plural(row.batch, 'operation')],
        ['Tries', String(suite.tries)],
        [
          'Shown on the board',
          state.mode === 'first' ? 'First try' : 'Best repeat',
        ],
        ['Recorded value', 'Batch total'],
      ]
    : [
        ['Frequency', 'Once'],
        ['When', 'Before timed tries'],
        ['Measurement', isProvision ? 'Provisioning' : 'Load'],
        ['Ranking', isProvision ? 'Never ranked' : 'Load only'],
      ];
  const params = new URLSearchParams(
    boardHash({ ...state, suite: 'micro' }, bootstrap).split('?')[1] ?? '',
  );
  params.set('metric', row.op);
  params.set('pin', row.op);
  params.delete('direction');
  if (state.matrix.micro.columns)
    params.set(
      'columns',
      [...new Set([...state.matrix.micro.columns, row.op])].join(','),
    );
  return (
    <section
      className="explorer-section"
      id="dataset"
      aria-labelledby="dataset-title"
    >
      <div className="section-head">
        <h2 id="dataset-title" tabIndex={-1}>
          Operation explorer
        </h2>
        <p>
          Understand the procedure, inputs, and timing boundaries of each
          operation.
        </p>
      </div>
      <div className="explorer">
        <div
          className="explorer-list"
          id="selectors-operation"
          role="group"
          aria-label="Operation"
        >
          {groups.map((group) => (
            <Fragment key={group.title}>
              <h2 className="explorer-group">{group.title}</h2>
              {group.rows.map((item) => (
                <button
                  key={item.op}
                  className={`selector explorer-option${row.op === item.op ? ' selector-active' : ''}`}
                  type="button"
                  id={`operation-${item.op}`}
                  aria-pressed={row.op === item.op}
                  aria-label={`${item.label} (${item.batch ? `${fmt(item.batch)} per batch` : 'once'})`}
                  onClick={() => update({ op: item.op })}
                >
                  <span className="explorer-option-name">{item.label}</span>
                  <span className="explorer-option-id">
                    {item.batch ? `×${fmt(item.batch)}` : 'once'}
                  </span>
                </button>
              ))}
            </Fragment>
          ))}
        </div>
        <div className="operation-document">
          <article className="explorer-stage" aria-labelledby="operation-name">
            <div className="stage-head">
              <h2 id="operation-name">{row.label}</h2>
              <span className="stage-id" id="operation-id">
                {groups.find((group) => group.rows.includes(row))?.title}
              </span>
            </div>
            <p className="stage-caption" id="operation-caption">
              {row.title}
            </p>
            <figure className="stage-figure">
              <div className="scene" id="operation-scene">
                <Scene
                  key={row.op}
                  spec={scenes[row.op]}
                  alt={`${row.label}: ${row.title}`}
                  fallback={
                    <p className="diagram-missing">
                      This diagram needs Canvas; the description above says what
                      is timed.
                    </p>
                  }
                />
              </div>
              <figcaption className="diagram-disclaimer">
                Illustrative: beads are commits, open circles are new branch
                heads, diamonds are reads and squares are writes. Animation
                speed is not a result.
              </figcaption>
            </figure>
            <div className="stage-facts">
              <div className="operation-protocol">
                <h3>Measurement protocol</h3>
                <dl className="measurement-facts" id="operation-facts">
                  {facts.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="protocol-note" id="operation-protocol-note">
                  {row.batch
                    ? `${isData ? 'Each workload uses its own child branch. ' : ''}Values are batch totals, not per-operation averages.`
                    : isProvision
                      ? 'Provisioning stays separate and never affects ranking.'
                      : 'Load is measured once. Provisioning is excluded from the load score.'}
                </p>
              </div>
            </div>
            <div className="operation-actions">
              <a
                className="button button-primary"
                id="operation-leaderboard"
                href={`#microbench?${params}`}
              >
                Compare on leaderboard{' '}
                <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M4 12l8-8M5 4h7v7" />
                </svg>
              </a>
              <a className="text-link" href="#methodology">
                Measurement methodology
              </a>
            </div>
          </article>
          <div className="operation-guide">
            <section
              className="operation-sequence"
              aria-labelledby="operation-sequence-title"
            >
              <h2 id="operation-sequence-title">Execution sequence</h2>
              <ol id="operation-steps">
                {guide.steps.map(([phase, title, text]) => (
                  <li key={phase}>
                    <h3>
                      {title}
                      <span className="operation-phase">{phase}</span>
                    </h3>
                    <p>{text}</p>
                  </li>
                ))}
              </ol>
            </section>
            <section
              className="operation-timing"
              aria-labelledby="operation-timing-title"
            >
              <h2 id="operation-timing-title">Timing boundaries</h2>
              <dl id="operation-timing">
                {guide.timing.map(([label, text]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{text}</dd>
                  </div>
                ))}
              </dl>
            </section>
            <section
              className="operation-query"
              aria-labelledby="operation-query-title"
            >
              <h2 id="operation-query-title">{guide.codeTitle}</h2>
              <p id="operation-query-note">{guide.codeNote}</p>
              <pre
                tabIndex={0}
                role="region"
                aria-labelledby="operation-query-title"
              >
                <code id="operation-query">{guide.code}</code>
              </pre>
            </section>
            <section
              className="operation-behavior"
              aria-labelledby="operation-behavior-title"
            >
              <h2 id="operation-behavior-title">Data and repeat behavior</h2>
              <dl id="operation-behavior">
                {guide.behavior.map(([label, text]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{text}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
          <p className="operation-source">
            <a
              className="text-link"
              id="operation-source"
              href={guide.source}
              target="_blank"
              rel="noopener"
            >
              Read the benchmark implementation{' '}
              <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 12l8-8M5 4h7v7" />
              </svg>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
        </div>
      </div>
    </section>
  );
}
