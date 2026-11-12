import { createPortal } from 'react-dom';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useApp } from '../../app/context';
import { Scene } from '../../components/scene';
import { seconds } from '../../domain/format';
import { completion, groupStats, outcomeLabel, SCENARIOS } from './domain';
import { DIAGRAM_HEIGHTS, SCENES, workflow } from './definitions';
import { getMacroGroups, getWorkflowKeys, scenarioName } from './model';
import type { WorkflowKey } from './types';

export function DiagramImage({ workflowKey }: { workflowKey: WorkflowKey }) {
  const spec = workflow(workflowKey);
  return (
    <img
      className="workflow-diagram"
      src={`workflow-diagrams/${workflowKey}.png`}
      alt={`${spec.name}, branch history: ${spec.alt}`}
      width={900}
      height={DIAGRAM_HEIGHTS[workflowKey]}
      decoding="async"
      loading="lazy"
    />
  );
}

interface PreviewSelection {
  key: WorkflowKey;
  anchor: HTMLElement;
  focusClose: boolean;
}

function WorkflowPopup({
  selection,
  dismiss,
  cancel,
  later,
}: {
  selection: PreviewSelection;
  dismiss: () => void;
  cancel: () => void;
  later: () => void;
}) {
  const ref = useRef<HTMLElement>(null),
    close = useRef<HTMLButtonElement>(null),
    app = useApp(),
    spec = workflow(selection.key);
  useLayoutEffect(() => {
    const popup = ref.current;
    if (!popup) return;
    popup.showPopover();
    const position = () => {
      const anchor = selection.anchor.getBoundingClientRect(),
        bounds = popup.getBoundingClientRect();
      popup.style.left = `${Math.max(12, Math.min(anchor.left, window.innerWidth - bounds.width - 12))}px`;
      popup.style.top = `${Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - bounds.height - 12))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    if (selection.focusClose) close.current?.focus();
    return () => {
      observer.disconnect();
      popup.hidePopover();
    };
  }, [selection]);
  const link = `#workflows?workflow=${selection.key}${app.state.host ? `&host=${encodeURIComponent(app.state.host)}` : ''}`;
  return createPortal(
    <aside
      ref={ref}
      id="workflow-preview"
      className="workflow-preview"
      popover="manual"
      aria-labelledby="workflow-preview-title"
      onPointerEnter={cancel}
      onPointerLeave={later}
      onFocusCapture={cancel}
      onBlurCapture={later}
    >
      <div className="preview-heading">
        <h3 id="workflow-preview-title">{SCENARIOS[selection.key]}</h3>
        <button
          ref={close}
          id="close-workflow-preview"
          className="preview-close"
          type="button"
          aria-label="Close workflow preview"
          onClick={dismiss}
        >
          Close
        </button>
      </div>
      <p id="workflow-preview-caption">{spec.caption}</p>
      <div id="workflow-preview-scene">
        <Scene
          key={selection.key}
          spec={SCENES[selection.key]!}
          alt={spec.alt}
          fallback={<DiagramImage workflowKey={selection.key} />}
        />
      </div>
      <a
        id="workflow-preview-link"
        className="text-link"
        href={link}
        onClick={dismiss}
      >
        Explore workflow
      </a>
    </aside>,
    document.body,
  );
}

export function useWorkflowPreview() {
  const app = useApp(),
    [selection, setSelection] = useState<PreviewSelection | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const dismiss = () => {
    cancel();
    selection?.anchor
      .querySelector<HTMLButtonElement>('.workflow-preview-trigger')
      ?.focus();
    setSelection(null);
  };
  const later = () => {
    cancel();
    timer.current = setTimeout(() => setSelection(null), 180);
  };
  const show = (key: WorkflowKey, anchor: HTMLElement, focusClose = false) => {
    cancel();
    setSelection((previous) =>
      previous?.key === key && !focusClose
        ? previous
        : { key, anchor, focusClose },
    );
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        selection?.anchor
          .querySelector<HTMLButtonElement>('.workflow-preview-trigger')
          ?.focus();
        setSelection(null);
      }
    };
    const hide = () => {
      if (document.hidden) setSelection(null);
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest('dialog'))
        setSelection(null);
    };
    const resize = () => setSelection(null);
    document.addEventListener('keydown', escape);
    document.addEventListener('visibilitychange', hide);
    document.addEventListener('focusin', focus);
    window.addEventListener('resize', resize);
    return () => {
      cancel();
      document.removeEventListener('keydown', escape);
      document.removeEventListener('visibilitychange', hide);
      document.removeEventListener('focusin', focus);
      window.removeEventListener('resize', resize);
    };
  }, [selection]);
  useEffect(() => {
    setSelection(null);
  }, [app.state.suite, app.state.host, app.state.rank]);
  const headers = (key: WorkflowKey) => ({
    onPointerEnter: (event: React.PointerEvent<HTMLTableCellElement>) =>
      show(key, event.currentTarget),
    onPointerLeave: later,
    onFocusCapture: (event: React.FocusEvent<HTMLTableCellElement>) =>
      show(key, event.currentTarget),
    onBlurCapture: later,
  });
  const button = (key: WorkflowKey): ReactNode => (
    <button
      type="button"
      className="workflow-preview-trigger"
      aria-label={`Preview ${workflow(key).name}`}
      aria-controls="workflow-preview"
      aria-expanded={selection?.key === key}
      onClick={(event) => {
        const anchor = event.currentTarget.closest('th');
        if (anchor) show(key, anchor, true);
      }}
    >
      <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 7v5M8 4v.1M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13" />
      </svg>
    </button>
  );
  return {
    headers,
    button,
    popup: selection ? (
      <WorkflowPopup
        selection={selection}
        dismiss={dismiss}
        cancel={cancel}
        later={later}
      />
    ) : null,
  };
}

export function WorkflowExplorer() {
  const app = useApp(),
    keys = getWorkflowKeys(app.bootstrap),
    key =
      keys.find((value) => value === app.state.workflow) ?? keys[0] ?? 'rl_env',
    current = workflow(key, app.bootstrap.macroSuite.scenarios),
    group = getMacroGroups(app.bootstrap, app.state)[0];
  const stats = group ? groupStats(group, key) : null;
  const timed = stats?.timed ?? [],
    maximum = timed.at(-1)?.t ?? 0,
    compared = timed.length >= 2;
  return (
    <section
      className="explorer-section"
      id="workflows"
      aria-labelledby="workflows-title"
    >
      <div className="section-head">
        <h2 id="workflows-title" tabIndex={-1}>
          The workflows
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
              className={`selector explorer-option${key === value ? ' selector-active' : ''}`}
              id={`workflow-${value}`}
              aria-label={scenarioName(value, app.bootstrap)}
              aria-pressed={key === value}
              onClick={() => {
                app.update({ workflow: value });
                app.navigate(
                  `#workflows?workflow=${value}&host=${encodeURIComponent(app.state.host)}`,
                );
              }}
            >
              <span className="explorer-option-name">
                {workflow(value, app.bootstrap.macroSuite.scenarios).name}
              </span>
              <span className="explorer-option-id">
                {scenarioName(value, app.bootstrap).split(' ')[0]}
              </span>
            </button>
          ))}
        </div>
        <article className="explorer-stage" aria-labelledby="workflow-name">
          <div className="stage-head">
            <h2 id="workflow-name">{current.name}</h2>
            <span className="stage-id" id="workflow-id">
              {scenarioName(key, app.bootstrap).split(' ')[0]}
            </span>
          </div>
          <p
            className="stage-caption"
            id="workflow-caption"
            hidden={!current.caption}
          >
            {current.caption}
          </p>
          <figure className="stage-figure">
            <div className="scene" id="workflow-scene">
              {SCENES[key] && current.alt ? (
                <Scene
                  key={key}
                  spec={SCENES[key]}
                  alt={`${current.name}, branch history: ${current.alt}`}
                  fallback={<DiagramImage workflowKey={key} />}
                />
              ) : (
                <p className="diagram-missing">
                  Diagram not available. See the attempt details.
                </p>
              )}
            </div>
            <figcaption className="diagram-disclaimer">
              Illustrative branch history, not a trace of any attempt: commit
              spacing and counts are not measured.
            </figcaption>
          </figure>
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
              <h3>Completion time</h3>
              <div id="workflow-results">
                {group ? (
                  <div className="duration-comparison">
                    <ol
                      className="result-bars"
                      aria-label={`${current.name}: completion time per system. Shorter duration is faster.`}
                    >
                      {timed.map(({ c, t }) => (
                        <li key={c.campaign_id}>
                          <span className="result-name">{c.system}</span>
                          {compared && maximum > 0 ? (
                            <span className="duration-track" aria-hidden="true">
                              <span
                                className="duration-fill"
                                style={{ width: `${(t / maximum) * 100}%` }}
                              />
                            </span>
                          ) : (
                            <span />
                          )}
                          <span className="metric-value">{seconds(t)}</span>
                          {compared && t === timed[0]?.t && (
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
                            <span className="cell-missing">
                              {outcomeLabel(campaign.attempts[key])}
                            </span>
                          </li>
                        ))}
                    </ol>
                    <p className="fine">
                      Lower is faster · {group.rows[0]?.environment?.cpu} ·{' '}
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
