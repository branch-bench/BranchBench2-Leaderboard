import { clsx } from 'clsx';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Icon } from '../../components/icon';
import type { BranchSpec, BranchTone } from './types';

/** Seconds each animation mode takes to draw. Stepwise mode uses a slower commit-wise sweep. */
const COMPACT_SWEEP = 2.6;
const STEPWISE_SWEEP = 5.4;

const at = (time: number, sweep: number, extra = 0) =>
  ({ '--d': `${(time * sweep + extra).toFixed(2)}s` }) as CSSProperties;
const span = (from: number, to: number, sweep: number) =>
  ({
    ...at(from, sweep),
    '--t': `${Math.max(0.15, (to - from) * sweep).toFixed(2)}s`,
  }) as CSSProperties;

const toneClass: Readonly<Record<BranchTone, string>> = {
  main: 'm',
  branch: 'b',
  operation: 'op',
};

const markerId = (base: string, tone: BranchTone) =>
  `${base}-${toneClass[tone]}`;

function labelContent(text: string): ReactNode {
  if (!text.includes('_')) return text;
  const tokens = text.split(/(_[A-Za-z0-9]+)/g).filter(Boolean);
  let afterSub = false;
  return tokens.map((token, index) => {
    if (token.startsWith('_')) {
      afterSub = true;
      return (
        <tspan key={index} className="sub" dy="2.5">
          {token.slice(1)}
        </tspan>
      );
    }
    const reset = afterSub;
    afterSub = false;
    return (
      <tspan key={index} dy={reset ? '-2.5' : undefined}>
        {token}
      </tspan>
    );
  });
}

function Figure1Legend() {
  const arrowId = `legend-arrow-${useId().replaceAll(':', '')}`;
  return (
    <ul className="diagram-legend" aria-label="Figure 1 legend">
      <li>
        <svg className="legend-swatch" viewBox="0 0 18 14" aria-hidden="true">
          <circle className="legend-start" cx="9" cy="7" r="4.5" />
        </svg>
        <span>starting state</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 18 14" aria-hidden="true">
          <circle className="legend-main" cx="9" cy="7" r="4" />
        </svg>
        <span>main commit</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 18 14" aria-hidden="true">
          <circle className="legend-branch" cx="9" cy="7" r="4" />
        </svg>
        <span>side-branch commit</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 18 14" aria-hidden="true">
          <circle className="legend-read" cx="9" cy="7" r="4.5" />
        </svg>
        <span>final state read across branches</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 22 14" aria-hidden="true">
          <defs>
            <marker
              id={`${arrowId}-b`}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path className="legend-marker-b" d="M0 0L8 4L0 8Z" />
            </marker>
          </defs>
          <path
            className="legend-merge"
            d="M2 7H19"
            markerEnd={`url(#${arrowId}-b)`}
          />
        </svg>
        <span>merge</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 22 14" aria-hidden="true">
          <defs>
            <marker
              id={`${arrowId}-op`}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path className="legend-marker-op" d="M0 0L8 4L0 8Z" />
            </marker>
          </defs>
          <path
            className="legend-rebase"
            d="M2 7H19"
            markerEnd={`url(#${arrowId}-op)`}
          />
        </svg>
        <span>rebase or reset</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 22 14" aria-hidden="true">
          <path className="legend-diff" d="M2 7H20" />
        </svg>
        <span>diff</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 18 14" aria-hidden="true">
          <text className="legend-conflict" x="9" y="11" textAnchor="middle">
            !
          </text>
        </svg>
        <span>conflict</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 18 14" aria-hidden="true">
          <path className="legend-deleted" d="M5 3L13 11M13 3L5 11" />
        </svg>
        <span>deleted</span>
      </li>
      <li>
        <svg className="legend-swatch" viewBox="0 0 22 14" aria-hidden="true">
          <path className="legend-heavy" d="M2 7H20" />
        </svg>
        <span>heavy read or write traffic</span>
      </li>
    </ul>
  );
}

function marks(spec: BranchSpec, markerBase: string, sweep: number) {
  const paths: ReactNode[] = [],
    nodes: ReactNode[] = [],
    labels: ReactNode[] = [];
  spec.marks.forEach((mark, index) => {
    switch (mark.kind) {
      case 'path':
        paths.push(
          <path
            key={index}
            className={clsx(
              'seg',
              toneClass[mark.tone],
              mark.weight,
              mark.line,
              mark.arrow && 'arrow',
            )}
            style={
              mark.arrow ? at(mark.to, sweep) : span(mark.from, mark.to, sweep)
            }
            d={mark.d}
            markerEnd={
              mark.arrow
                ? `url(#${markerId(markerBase, mark.tone)})`
                : undefined
            }
          />,
        );
        break;
      case 'node':
        if (mark.node === 'deleted') {
          nodes.push(
            <path
              key={index}
              className="end deleted"
              style={at(mark.at, sweep)}
              d={`M${mark.x - 4} ${mark.y - 4}L${mark.x + 4} ${mark.y + 4}M${mark.x + 4} ${mark.y - 4}L${mark.x - 4} ${mark.y + 4}`}
            />,
          );
          break;
        }
        if (mark.node === 'conflict') {
          nodes.push(
            <text
              key={index}
              className="symbol conflict"
              style={at(mark.at, sweep)}
              x={mark.x}
              y={mark.y + 4}
              textAnchor="middle"
            >
              !
            </text>,
          );
          break;
        }
        nodes.push(
          <circle
            key={index}
            className={clsx('dot', `node-${mark.node}`)}
            style={at(mark.at, sweep)}
            cx={mark.x}
            cy={mark.y}
            r={mark.node === 'start' || mark.node === 'read' ? 5 : 4}
          />,
        );
        break;
      case 'label':
        labels.push(
          <text
            key={index}
            className={clsx('note', mark.variant)}
            style={at(mark.at, sweep, 0.08)}
            x={mark.x}
            y={mark.y}
            textAnchor={mark.anchor}
          >
            {labelContent(mark.text)}
          </text>,
        );
        break;
      default: {
        const unknown: never = mark;
        throw new Error(`Unknown branch mark ${String(unknown)}`);
      }
    }
  });
  return [...paths, ...nodes, ...labels];
}

/**
 * A small Figure 1 instance of the workflow's branch history.
 * It draws once in scenario order whenever the workflow changes, and Replay draws it again.
 */
export function BranchDiagram({
  spec,
  name,
  description,
  showCaption = true,
  showLegend = false,
  stepwise = false,
}: {
  spec: BranchSpec;
  name: string;
  /** The history in words, for readers who cannot see the drawing. */
  description: string;
  /** The verbatim Figure 1 caption belongs on the detailed workflow view. */
  showCaption?: boolean;
  /** Full Figure 1 legend for the Workflows explorer view. */
  showLegend?: boolean;
  /** A workflow view autoplays slowly and reports each commit-wise step. */
  stepwise?: boolean;
}) {
  const ref = useRef<HTMLElement>(null),
    progressTimers = useRef<number[]>([]),
    markerBase = `branch-${useId().replaceAll(':', '')}`,
    sweep = stepwise ? STEPWISE_SWEEP : COMPACT_SWEEP,
    progressTimes = useMemo(
      () =>
        [
          ...new Set(
            spec.marks
              .filter((mark) => mark.kind === 'node')
              .map((mark) => mark.at),
          ),
        ].sort((left, right) => left - right),
      [spec],
    ),
    [progress, setProgress] = useState(progressTimes.length);
  const clearProgress = useCallback(() => {
    progressTimers.current.forEach((timer) => window.clearTimeout(timer));
    progressTimers.current = [];
  }, []);
  const play = useCallback(() => {
    const figure = ref.current;
    if (!figure) return;
    clearProgress();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setProgress(progressTimes.length);
      return;
    }
    if (stepwise) {
      setProgress(0);
      progressTimers.current = progressTimes.map((time, index) =>
        window.setTimeout(
          () => setProgress(index + 1),
          Math.max(0, time * sweep * 1000),
        ),
      );
    }
    for (const path of figure.querySelectorAll<SVGPathElement>('.seg'))
      path.style.setProperty('--len', `${path.getTotalLength().toFixed(1)}px`);
    figure.classList.remove('play');
    void figure.getBoundingClientRect();
    figure.classList.add('play');
  }, [clearProgress, progressTimes, stepwise, sweep]);
  useLayoutEffect(() => {
    play();
    return clearProgress;
  }, [clearProgress, play]);
  return (
    <figure ref={ref} className="diagram">
      <svg
        viewBox={`0 0 ${spec.width} ${spec.height}`}
        role="img"
        aria-label={name}
      >
        <desc>{description}</desc>
        <defs>
          {(Object.keys(toneClass) as BranchTone[]).map((tone) => (
            <marker
              key={tone}
              id={markerId(markerBase, tone)}
              viewBox="0 0 12 8"
              refX="12"
              refY="4"
              markerWidth="7.5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path className={`marker-${toneClass[tone]}`} d="M0 0L8 4L0 8Z" />
            </marker>
          ))}
        </defs>
        {marks(spec, markerBase, sweep)}
      </svg>
      {showLegend && <Figure1Legend />}
      <figcaption className={clsx('fig-foot', !showCaption && 'controls-only')}>
        {showCaption && (
          <span>
            Figure 1: Example branch shapes for the six scenarios. Each panel
            shows a small instance of the scenario’s branch history; the driver
            settings in Table 3 control its scale. Thick edges mark heavy read
            or write traffic.
          </span>
        )}
        <div className="diagram-controls">
          {stepwise && progressTimes.length > 0 && (
            <span className="diagram-progress" aria-live="polite">
              Frame {Math.max(1, progress)} of {progressTimes.length}
            </span>
          )}
          <button type="button" className="replay" onClick={play}>
            <Icon kind="replay" />
            Replay
          </button>
        </div>
      </figcaption>
    </figure>
  );
}
