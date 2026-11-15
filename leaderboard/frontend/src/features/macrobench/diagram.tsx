import { clsx } from 'clsx';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Icon } from '../../components/icon';
import type { BranchSpec } from './types';

/** Seconds the whole history takes to draw; x = 1 lands at this time. */
const SWEEP = 2.6;
const LEFT = 104,
  RIGHT = 352,
  TOP = 28,
  GAP = 36,
  WIDTH = 360;

const X = (x: number) => +(LEFT + (RIGHT - LEFT) * x).toFixed(1);
const Y = (lane: number) => TOP + GAP * lane;
const at = (x: number, extra = 0) =>
  ({ '--d': `${(x * SWEEP + extra).toFixed(2)}s` }) as CSSProperties;
const span = (from: number, to: number) =>
  ({
    ...at(from),
    '--t': `${Math.max(0.15, (to - from) * SWEEP).toFixed(2)}s`,
  }) as CSSProperties;

function marks(spec: BranchSpec) {
  const tone = (lane: number) => (lane === spec.main ? 'm' : 'b');
  const lines: ReactNode[] = [],
    dots: ReactNode[] = [],
    notes: ReactNode[] = [];
  spec.lanes.forEach((label, lane) =>
    lines.push(
      <line
        key={`g${lane}`}
        className="guide"
        x1={LEFT}
        y1={Y(lane)}
        x2={RIGHT}
        y2={Y(lane)}
      />,
      <text key={`l${lane}`} className="lane" x={0} y={Y(lane) + 4}>
        {label}
      </text>,
    ),
  );
  spec.cmd.forEach((command, index) => {
    switch (command[0]) {
      case 's': {
        const [, lane, from, to, ghost] = command;
        lines.push(
          <path
            key={index}
            className={clsx('seg', tone(lane), ghost)}
            style={span(from, to)}
            d={`M${X(from)} ${Y(lane)}H${X(to)}`}
          />,
        );
        break;
      }
      case 'f': {
        const [, fromLane, from, toLane, to, ghost] = command,
          dx = (X(to) - X(from)) / 2;
        lines.push(
          <path
            key={index}
            className={clsx(
              'seg',
              tone(toLane === spec.main ? fromLane : toLane),
              ghost,
            )}
            style={span(from, to)}
            d={`M${X(from)} ${Y(fromLane)}C${X(from) + dx} ${Y(fromLane)} ${X(to) - dx} ${Y(toLane)} ${X(to)} ${Y(toLane)}`}
          />,
        );
        break;
      }
      case 'c': {
        const [, lane, x, mark] = command;
        dots.push(
          <circle
            key={index}
            className={clsx('dot', tone(lane), mark)}
            style={at(x)}
            cx={X(x)}
            cy={Y(lane)}
            r={4.5}
          />,
        );
        break;
      }
      case 'e': {
        const [, lane, x] = command;
        dots.push(
          <path
            key={index}
            className={`end ${tone(lane)}`}
            style={at(x)}
            d={`M${X(x)} ${Y(lane) - 6}V${Y(lane) + 6}`}
          />,
        );
        break;
      }
      case 'n': {
        const [, lane, x, text, place = ''] = command;
        notes.push(
          <text
            key={index}
            className="note"
            style={at(Math.min(x, 1), 0.1)}
            x={X(x)}
            y={place.includes('b') ? Y(lane) + 20 : Y(lane) - 10}
            textAnchor={
              place === 'be' ? 'end' : place === 'bm' ? 'middle' : undefined
            }
          >
            {text}
          </text>,
        );
        break;
      }
      default: {
        const unknown: never = command;
        throw new Error(`Unknown branch mark ${String(unknown)}`);
      }
    }
  });
  return [...lines, ...dots, ...notes];
}

/**
 * The workflow's branch history as lanes: main in ink, branches in violet, commits as dots and deleted refs as ticks.
 * It draws itself once in time order whenever the workflow changes, and Replay draws it again.
 */
export function BranchDiagram({
  spec,
  name,
  description,
}: {
  spec: BranchSpec;
  name: string;
  /** The history in words, for readers who cannot see the drawing. */
  description: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const play = useCallback(() => {
    const figure = ref.current;
    if (!figure || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return;
    for (const path of figure.querySelectorAll<SVGPathElement>(
      '.seg:not(.ghost)',
    ))
      path.style.setProperty('--len', `${path.getTotalLength().toFixed(1)}px`);
    figure.classList.remove('play');
    void figure.getBoundingClientRect();
    figure.classList.add('play');
  }, []);
  useLayoutEffect(play, [spec, play]);
  const height = TOP + GAP * (spec.lanes.length - 1) + 30;
  return (
    <figure ref={ref} className="diagram">
      <svg
        viewBox={`0 0 ${WIDTH} ${height}`}
        role="img"
        aria-label={`Illustrative branch history for ${name}`}
      >
        <desc>{description}</desc>
        {marks(spec)}
      </svg>
      <figcaption className="fig-foot">
        <span>Illustrative branch history, not a trace of any attempt.</span>
        <button type="button" className="replay" onClick={play}>
          <Icon kind="replay" />
          Replay
        </button>
      </figcaption>
    </figure>
  );
}
