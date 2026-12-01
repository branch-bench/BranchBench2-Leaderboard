import { clsx } from 'clsx';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { Modes } from '../../components/modes';
import { StatusIcon } from '../../components/status';
import { useTip } from '../../components/tip';
import { capitalize, fixed, ordinal, systemLabel } from '../../domain/format';
import {
  analysisWorkerTime,
  scenarioDataWorkerSec,
  timetableSeconds,
  timetableStatus,
} from './domain';
import { heatFor, tableRowId, type Stats } from './board';
import { useCatalog } from './hooks';
import { endLabels, rankScale, storyText, type Mode } from './rankchart-layout';
import type { TimetableRow, WorkflowKey } from './types';

interface Geometry {
  readonly width: number;
  readonly xs: readonly number[];
}

const SWEEP = 0.26,
  MORPH_MS = 600;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (t: number) => 1 - (1 - t) ** 3;

/** Column centres: under the heatmap's workflow columns when every name fits at both ends, otherwise evenly spaced. */
function measure(box: HTMLDivElement, columns: number): Geometry {
  const width = Math.round(box.clientWidth),
    last = columns - 1,
    widest = (selector: string) =>
      Math.ceil(
        Math.max(
          0,
          ...[...box.querySelectorAll<SVGGraphicsElement>(selector)].map(
            (node) => node.getBBox().width,
          ),
        ),
      );
  // Each side fits the longest name, its 22px offset, and room for the bold highlight. Columns fit the widest head.
  const pad = widest('.lbl.left text') + 32,
    heads = [...document.querySelectorAll('#macro-table thead th.wf')],
    scroller = document.querySelector('#macro-table')?.parentElement,
    origin = box.getBoundingClientRect().left;
  if (
    heads.length === columns &&
    scroller &&
    scroller.scrollWidth <= scroller.clientWidth + 1
  ) {
    const xs = heads.map((th) => {
      const r = th.getBoundingClientRect();
      return Math.round(r.left + r.width / 2 - origin);
    });
    if ((xs[0] ?? 0) >= pad && width - (xs[last] ?? 0) >= pad)
      return { width, xs };
  }
  const full = Math.max(
    width,
    2 * pad + (widest('.colhead') + 16) * Math.max(1, last),
  );
  return {
    width: full,
    xs: Array.from({ length: columns }, (_, c) =>
      Math.round(pad + ((full - 2 * pad) * c) / Math.max(1, last)),
    ),
  };
}

/** Measures the column centres whenever the chart's box or its rows change. */
function useColumnGeometry(
  box: RefObject<HTMLDivElement | null>,
  columns: number,
  shape: string,
) {
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const update = () => setGeometry(measure(element, columns));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, columns, shape]);
  return geometry;
}

/** The lines' positions in the current view. Switching views tweens from wherever the lines are, so it can be interrupted. */
function useMorph(target: (mode: Mode) => number[][], shape: string) {
  const raf = useRef(0);
  const [mode, setMode] = useState<Mode>('rank'),
    [moving, setMoving] = useState<readonly (readonly number[])[] | null>(null);
  const ys = moving ?? target(mode);
  useLayoutEffect(() => {
    cancelAnimationFrame(raf.current);
    setMoving(null);
  }, [shape]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const switchTo = (next: Mode) => {
    const from = ys,
      to = target(next);
    setMode(next);
    cancelAnimationFrame(raf.current);
    if (still()) {
      setMoving(null);
      return;
    }
    const start = performance.now();
    const frame = (now: number) => {
      const k = ease(Math.min(1, (now - start) / MORPH_MS));
      setMoving(
        from.map((line, i) =>
          line.map((y, c) => y + ((to[i]?.[c] ?? y) - y) * k),
        ),
      );
      if (k < 1) raf.current = requestAnimationFrame(frame);
      else setMoving(null);
    };
    raf.current = requestAnimationFrame(frame);
  };
  return { mode, ys, switchTo };
}

/**
 * The first time the chart scrolls into view it draws in column order: dots land by rank, then lines grow to the next
 * column. Heads, names and values are in place from the start.
 */
function useEntrance(box: RefObject<HTMLDivElement | null>, last: number) {
  const played = useRef(false);
  useEffect(() => {
    const element = box.current;
    if (!element || played.current || still()) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        played.current = true;
        const at = (node: SVGElement, delay: number, duration?: number) => {
          node.style.setProperty('--d', `${delay.toFixed(2)}s`);
          if (duration) node.style.setProperty('--t', `${duration}s`);
        };
        element.querySelectorAll<SVGGElement>('.sys').forEach((g) => {
          g.querySelectorAll<SVGPathElement>('.seg').forEach((path, c) => {
            path.style.setProperty(
              '--len',
              `${path.getTotalLength().toFixed(1)}px`,
            );
            at(path, c * SWEEP + 0.1, 0.3);
          });
          g.querySelectorAll<SVGElement>('[data-c]').forEach((node) => {
            const c = Number(node.dataset.c),
              place = Number(node.dataset.place);
            at(node, c * SWEEP + 0.06 + place * 0.012);
          });
        });
        element.classList.remove('play');
        void element.getBoundingClientRect();
        element.classList.add('play');
        window.setTimeout(
          () => element.classList.remove('play'),
          (last * SWEEP + 0.9) * 1000,
        );
      },
      { threshold: 0.3 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, last]);
}

/** The tooltip of one dot: rank, time and gap, and the split of worker time between branch and data operations. */
function DotTip<Row extends TimetableRow>({
  row,
  label,
  name,
  stats,
  low,
  workflowKey,
}: {
  row: Row;
  label: string;
  name: string;
  stats: Stats<Row>;
  low: number | null;
  workflowKey: WorkflowKey;
}) {
  const time = timetableSeconds(row, workflowKey);
  if (time === null) {
    const status = timetableStatus(row, workflowKey);
    return (
      <>
        <b>
          {label}, {name}
        </b>
        {status?.label ?? 'Not recorded'}.
        {status?.reason ? ` ${status.reason}` : ''}
      </>
    );
  }
  const worker =
      'attempts' in row ? analysisWorkerTime(row, workflowKey) : null,
    dataSec = worker ? scenarioDataWorkerSec(worker, workflowKey) : null,
    total = worker && dataSec !== null ? worker.branch_sec + dataSec : 0;
  return (
    <>
      <b>
        {label}, {name}
      </b>
      {capitalize(ordinal(stats.rank.get(row) ?? 0))} of {stats.timed.length} in{' '}
      {fixed(time)} s
      {low !== null && low > 0
        ? `, ${fixed(time / low)}× the fastest time.`
        : time <= 0
          ? ', fastest (ratio undefined at 0.00 s).'
          : ', ratio undefined (fastest recorded at 0.00 s).'}
      {worker && dataSec !== null && total > 0 && (
        <>
          <span className="tsplit" aria-hidden="true">
            <i
              style={
                {
                  '--w': `${((worker.branch_sec / total) * 100).toFixed(1)}%`,
                } as CSSProperties
              }
            />
            <i
              style={
                {
                  '--w': `${((dataSec / total) * 100).toFixed(1)}%`,
                } as CSSProperties
              }
            />
          </span>
          <span className="tleg">
            <span>Branch ops {fixed(worker.branch_sec)} worker-sec</span>
            <span>Data ops {fixed(dataSec)} worker-sec</span>
          </span>
        </>
      )}
      {worker && dataSec === null && (
        <span className="tleg">
          <span>Branch ops {fixed(worker.branch_sec)} worker-sec</span>
          <span>Data ops Not recorded in summary</span>
        </span>
      )}
    </>
  );
}

function RankLabel({
  system,
  side,
  x,
  y,
  width,
  pressed,
  hidden = false,
  onKeyDown,
}: {
  system: string;
  side: 'left' | 'right';
  x: number;
  y: number;
  width: number;
  pressed: boolean;
  hidden?: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  return (
    <g
      className={`lbl ${side}`}
      role="button"
      tabIndex={hidden ? -1 : 0}
      aria-hidden={hidden || undefined}
      aria-label={`Follow ${system}`}
      aria-pressed={pressed}
      onKeyDown={onKeyDown}
    >
      <rect
        className="label-hit"
        x={side === 'left' ? x + 4 - width : x - 4}
        y={y - 16}
        width={width}
        height={24}
      />
      <text x={x} y={y} textAnchor={side === 'left' ? 'end' : 'start'}>
        {system}
      </text>
    </g>
  );
}

/**
 * System rank by workflow: each system is one line through its rank in every workflow, with names at both ends and each
 * dot in its cell's ColorBrewer class. Rank and Gap to fastest morph into each other, and the chart draws itself once.
 */
export function RankChart<Row extends TimetableRow>({
  rows,
  shown,
  stats,
  sorted,
  hover,
  pin,
  onHover,
  onPin,
}: {
  rows: readonly Row[];
  shown: ReadonlySet<Row>;
  stats: Readonly<Record<WorkflowKey, Stats<Row>>>;
  sorted: WorkflowKey;
  hover: string | null;
  pin: string | null;
  onHover: (id: string | null) => void;
  onPin: (id: string | null) => void;
}) {
  const tip = useTip(),
    { keys, workflow } = useCatalog();
  const box = useRef<HTMLDivElement>(null);
  const last = keys.length - 1,
    scale = rankScale(rows, keys, stats),
    heat = heatFor(rows, keys),
    { lane, height, lows } = scale,
    shape = `${rows.map(tableRowId).join()}|${keys.join()}`;
  const { mode, ys, switchTo } = useMorph(scale.target, shape),
    geometry = useColumnGeometry(box, keys.length, shape);
  useEntrance(box, last);
  const choose = (next: Mode) => {
    if (next === mode) return;
    box.current?.classList.remove('play');
    switchTo(next);
  };

  const leader = stats[sorted].timed[0]?.campaign ?? null,
    focusId = hover ?? pin ?? (leader && tableRowId(leader)),
    focus = rows.find((row) => tableRowId(row) === focusId) ?? null,
    preview = rows.some((row) => 'runs' in row);
  const story = storyText({
    focus,
    leader: hover === null && pin === null ? leader : null,
    sortedName: workflow(sorted).name,
    preview,
    label: focus ? systemLabel(focus, rows) : undefined,
  });

  const xs = geometry?.xs ?? keys.map((_, c) => 180 + c * 120),
    width = geometry?.width ?? 180 * 2 + last * 120,
    sortedIndex = Math.max(0, keys.indexOf(sorted)),
    band =
      keys.length > 1 ? Math.min(112, (xs[1] ?? 0) - (xs[0] ?? 0) - 10) : 112;
  const leftX = (xs[0] ?? 0) - 22,
    rightX = (xs[last] ?? 0) + 22,
    leftY = endLabels(rows, ys, 0, lane, true),
    rightY = endLabels(rows, ys, last, lane, false);
  const toggle = (id: string) => onPin(pin === id ? null : id);
  // The followed system draws last, so its line sits on top.
  const order = rows
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        Number(tableRowId(a.row) === focusId) -
        Number(tableRowId(b.row) === focusId),
    );

  return (
    <section className="ranks" aria-labelledby="rank-title">
      <div className="ranks-top">
        <div>
          <h2 id="rank-title">System rank by workflow</h2>
          <p className="story" id="rank-story" aria-live="polite">
            {story}
          </p>
        </div>
        <Modes
          label="Chart view"
          options={[
            ['rank', 'Rank'],
            ['gap', 'Gap to fastest'],
          ]}
          value={mode}
          onChange={choose}
        />
      </div>
      <div
        ref={box}
        className={clsx('rk', mode === 'gap' && 'mode-gap', focus && 'has-hl')}
      >
        <svg
          role="group"
          aria-labelledby="rank-title rank-story"
          viewBox={`0 0 ${width} ${height}`}
          height={height}
          style={{ minWidth: `${width}px` }}
          onPointerLeave={() => onHover(null)}
        >
          <rect
            className="band"
            x={0}
            y={4}
            width={band}
            height={height - 8}
            style={{
              transform: `translateX(${(xs[sortedIndex] ?? 0) - band / 2}px)`,
            }}
          />
          <rect
            className="plate-mark"
            x={0}
            y={0}
            width={24}
            height={4}
            style={{
              transform: `translateX(${(xs[sortedIndex] ?? 0) - 12}px)`,
            }}
          />
          <g className="heads">
            {keys.map((key, c) => (
              <text
                key={key}
                className={key === sorted ? 'colhead on' : 'colhead'}
                y={22}
              >
                {workflow(key).head.map((line, k) => (
                  <tspan key={line} x={xs[c]} dy={k ? 15 : 0}>
                    {line}
                  </tspan>
                ))}
              </text>
            ))}
          </g>
          <g className="guides" aria-hidden="true">
            {scale.guides.map((step) => (
              <g key={step}>
                <line
                  className="guide"
                  x1={(xs[0] ?? 0) - 12}
                  x2={(xs[last] ?? 0) + 12}
                  y1={scale.yGap(step)}
                  y2={scale.yGap(step)}
                />
                <text
                  className="tick"
                  x={(xs[0] ?? 0) - 22}
                  y={scale.yGap(step) + 4}
                  textAnchor="end"
                >
                  {step}×
                </text>
              </g>
            ))}
          </g>
          <text
            className="lane-l"
            x={(xs[0] ?? 0) - 22}
            y={lane + 4}
            textAnchor="end"
          >
            {preview ? 'No preview time' : 'Unsuccessful or not run'}
          </text>
          {order.map(({ row, i }) => {
            const id = tableRowId(row),
              label = systemLabel(row, rows),
              line = ys[i] ?? [],
              y = (c: number) => (line[c] ?? lane).toFixed(1),
              times = keys.map((key) => timetableSeconds(row, key)),
              keyDown = (event: KeyboardEvent) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                toggle(id);
              };
            return (
              <g
                key={id}
                className={clsx(
                  'sys',
                  id === focusId && 'hl',
                  !shown.has(row) && 'out',
                )}
                onPointerEnter={() => onHover(id)}
                onClick={() => toggle(id)}
                onFocus={() => onHover(id)}
                onBlur={() => onHover(null)}
              >
                {keys.slice(1).map((key, c) => {
                  const x1 = xs[c] ?? 0,
                    x2 = xs[c + 1] ?? 0,
                    middle = (x1 + x2) / 2,
                    d = `M${x1} ${y(c)}C${middle} ${y(c)} ${middle} ${y(c + 1)} ${x2} ${y(c + 1)}`;
                  return (
                    <g key={key}>
                      <path
                        className={
                          times[c] !== null && times[c + 1] !== null
                            ? 'seg'
                            : 'seg lane'
                        }
                        d={d}
                      />
                      <path className="hit" d={d} />
                    </g>
                  );
                })}
                {keys.map((key, c) => {
                  const time = times[c],
                    place = stats[key].rank.get(row) ?? rows.length,
                    help = tip.target(() => (
                      <DotTip
                        row={row}
                        label={label}
                        name={workflow(key).name}
                        stats={stats[key]}
                        low={lows[c]}
                        workflowKey={key}
                      />
                    ));
                  if (time !== null)
                    return (
                      <circle
                        key={key}
                        className={`dot h${heat[key].level(time) ?? 5}`}
                        data-c={c}
                        data-place={place}
                        cx={xs[c]}
                        cy={y(c)}
                        r={5}
                        {...help}
                      />
                    );
                  const kind =
                    timetableStatus(row, key)?.kind ?? 'not_applicable';
                  return (
                    <g
                      key={key}
                      className={kind === 'failed' ? 'ico bad' : 'ico'}
                      data-c={c}
                      data-place={place}
                      transform={`translate(${(xs[c] ?? 0) - 8} ${(Number(y(c)) - 8).toFixed(1)})`}
                      {...help}
                    >
                      <circle className="ico-bg" cx={8} cy={8} r={8} />
                      <StatusIcon kind={kind} />
                    </g>
                  );
                })}
                {keys.map((key, c) => {
                  const time = times[c],
                    low = lows[c];
                  return (
                    <text
                      key={key}
                      className="val"
                      textAnchor="middle"
                      x={xs[c]}
                      y={(Number(y(c)) - 11).toFixed(1)}
                    >
                      {time === null
                        ? ''
                        : mode === 'rank'
                          ? fixed(time)
                          : low !== null && low > 0
                            ? `${fixed(time / low)}×`
                            : time <= 0
                              ? '1.00×'
                              : '—'}
                    </text>
                  );
                })}
                <RankLabel
                  system={label}
                  side="left"
                  x={leftX}
                  y={leftY.get(row) ?? lane}
                  width={leftX}
                  hidden={mode === 'gap'}
                  pressed={pin === id}
                  onKeyDown={keyDown}
                />
                <RankLabel
                  system={label}
                  side="right"
                  x={rightX}
                  y={rightY.get(row) ?? lane}
                  width={width - rightX}
                  pressed={pin === id}
                  onKeyDown={keyDown}
                />
              </g>
            );
          })}
        </svg>
      </div>
      <div className="key">
        <p>
          <span className="dot-key" aria-hidden="true" />
          Each dot matches its table cell color.
        </p>
        <p>
          Gap to fastest = <code>time / fastest</code> (<code>1×</code> =
          fastest, log scale).
        </p>
        <p>Select a system name or line to keep that system highlighted.</p>
        <p>
          Dashed: {preview ? 'no preview time' : 'unsuccessful or not run'} in
          that scenario
        </p>
      </div>
    </section>
  );
}
