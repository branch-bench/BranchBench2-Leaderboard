import { useEffect, useRef, useState, type ReactNode } from 'react';
const SCENE_SECONDS = 4.5;
type Position = (value: number) => number;
type LanePosition = (id: string) => number;
type Box = [number, number, number, number];
interface Offset {
  dx: number;
  dy: number;
}
interface LabelSpot {
  x: number;
  y: number;
  b: Box;
}
interface LineItem {
  kind: 'line';
  lane: string;
  x1: number;
  x2: number;
  t0: number;
  t1: number;
  fade?: number;
}
interface CurveItem {
  kind: 'curve';
  from: string;
  to: string;
  x1: number;
  x2: number;
  t0: number;
  t1: number;
  fade?: number;
}
interface MarkItem {
  kind: 'dot' | 'head';
  lane: string;
  x: number;
  t: number;
  fade?: number;
}
interface DataItem {
  kind: 'read' | 'write';
  lane: string;
  x: number;
  t: number;
  n: number;
}
interface RefItem {
  kind: 'ref';
  name: string;
  lane: string;
  at: readonly (readonly [number, number, string?])[];
  end?: number;
  below?: boolean;
}
interface TextItem {
  kind: 'text';
  lane: string;
  x: number;
  t: number;
  text: string;
  above?: boolean;
  align: CanvasTextAlign;
}
export type SceneItem =
  LineItem | CurveItem | MarkItem | DataItem | RefItem | TextItem;
export interface SceneSpec {
  readonly lanes: readonly (readonly [string, string, string, string])[];
  readonly items: readonly SceneItem[];
}
interface CompiledScene {
  lanes: {
    id: string;
    name: string;
    sub: string;
    color: string;
    start: number;
  }[];
  readonly items: readonly SceneItem[];
  offsets: Map<RefItem, Offset[]>;
  layout: Map<TextItem, LabelSpot>;
  layoutKey: string | null;
}
export const L = (
  lane: string,
  x1: number,
  x2: number,
  t0: number,
  t1: number,
  fade?: number,
): LineItem => ({ kind: 'line', lane, x1, x2, t0, t1, fade });
export const C = (
  from: string,
  x1: number,
  to: string,
  x2: number,
  t0: number,
  t1: number,
  fade?: number,
): CurveItem => ({ kind: 'curve', from, x1, to, x2, t0, t1, fade });
export const D = (
  lane: string,
  x: number,
  t: number,
  fade?: number,
): MarkItem => ({ kind: 'dot', lane, x, t, fade });
export const H = (
  lane: string,
  x: number,
  t: number,
  fade?: number,
): MarkItem => ({ kind: 'head', lane, x, t, fade });
export const R = (
  name: string,
  lane: string,
  at: RefItem['at'],
  end?: number,
  below?: boolean,
): RefItem => ({ kind: 'ref', name, lane, at, end, below });
export const T = (
  lane: string,
  x: number,
  t: number,
  text: string,
  above?: boolean,
  align: CanvasTextAlign = 'center',
): TextItem => ({ kind: 'text', lane, x, t, text, above, align });
export const Q = (lane: string, x: number, t: number, n = 1): DataItem => ({
  kind: 'read',
  lane,
  x,
  t,
  n,
});
export const W = (lane: string, x: number, t: number, n = 1): DataItem => ({
  kind: 'write',
  lane,
  x,
  t,
  n,
});
export const run = (
  lane: string,
  points: readonly (readonly [number, number, boolean?])[],
  fade?: number,
): SceneItem[] =>
  points.flatMap(([x, t, dot = true], i) => [
    ...(i ? [L(lane, points[i - 1][0], x, points[i - 1][1], t, fade)] : []),
    ...(dot ? [D(lane, x, t, fade)] : []),
  ]);
const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const easeInOut = (p: number) =>
  p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;
const easeOut = (p: number) => 1 - (1 - p) ** 3;
const portion = (t: number, t0: number, t1: number) =>
  Math.min(1, Math.max(0, t1 > t0 ? (t - t0) / (t1 - t0) : t >= t0 ? 1 : 0));
const soft = (item: { fade?: number }, t: number) =>
  item.fade === undefined
    ? 1
    : 1 - 0.65 * portion(t, item.fade, item.fade + 0.4);
function compileScene(raw: SceneSpec): CompiledScene {
  const lanes = raw.lanes.map(([id, name, sub, color]) => ({
    id,
    name,
    sub,
    color: token(`--lane-${color}`),
    start: Infinity,
  }));
  const byId = Object.fromEntries(lanes.map((l) => [l.id, l]));
  for (const item of raw.items) {
    // a lane's name appears when its first commit or trace does
    const lane = byId[item.kind === 'curve' ? item.to : item.lane],
      at =
        item.kind === 'ref' || item.kind === 'text'
          ? Infinity
          : item.kind === 'curve' || item.kind === 'line'
            ? item.t0
            : item.t;
    lane.start = Math.min(lane.start, at);
  }
  return {
    lanes,
    items: raw.items,
    offsets: new Map(),
    layout: new Map(),
    layoutKey: null,
  };
}
// Every mark of the finished scene as a box, so a ref chip or a label can be placed where nothing else is drawn.
function sceneBoxes(
  spec: CompiledScene,
  X: Position,
  Y: LanePosition,
  r: number,
  stroke: number,
) {
  const boxes: Box[] = [],
    pad = stroke / 2 + 2,
    box = (x0: number, y0: number, x1: number, y1: number) =>
      boxes.push([
        Math.min(x0, x1),
        Math.min(y0, y1),
        Math.max(x0, x1),
        Math.max(y0, y1),
      ]);
  for (const item of spec.items) {
    if (item.kind === 'line')
      box(X(item.x1), Y(item.lane) - pad, X(item.x2), Y(item.lane) + pad);
    else if (item.kind === 'curve') {
      const x1 = X(item.x1),
        y1 = Y(item.from),
        x2 = X(item.x2),
        y2 = Y(item.to),
        at = (u: number) => [
          x1 + (x2 - x1) * u,
          y1 + (y2 - y1) * u * u * (3 - 2 * u),
        ];
      for (let i = 0; i < 24; i++) {
        const [ax, ay] = at(i / 24),
          [bx, by] = at((i + 1) / 24);
        box(ax - pad, ay - pad, bx + pad, by + pad);
      }
    } else if (item.kind === 'dot' || item.kind === 'head') {
      const x = X(item.x),
        y = Y(item.lane),
        e = r + 3;
      box(x - e, y - e, x + e, y + e);
    } else if (item.kind === 'read' || item.kind === 'write') {
      const x = X(item.x),
        y = Y(item.lane) + 20,
        half = (item.n - 1) * 5.5 + 7;
      box(x - half, y - 7, x + half, y + 7);
    }
  }
  return boxes;
}
const meets = (a: Box, b: Box) =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
// A ref chip sits on its side of the lane at each of its keyframes. One that would cover a line, a mark or another chip
// slides along the lane to the nearest clear spot, then tries the other side, so a narrow scene never draws a name
// across the history.
function placeChips(
  ctx: CanvasRenderingContext2D,
  spec: CompiledScene,
  boxes: Box[],
  X: Position,
  Y: LanePosition,
  w: number,
  h: number,
  font: string,
) {
  const offsets = new Map<RefItem, Offset[]>(),
    taken: Box[] = [];
  ctx.font = font;
  for (const item of spec.items) {
    if (item.kind !== 'ref') continue;
    const width = ctx.measureText(item.name).width + 14,
      own: Box[] = [],
      side = item.below ? 20 : -20;
    const spots = [side, -side].flatMap((dy) =>
      [0, 8, -8, 16, -16, 24, -24, 32, -32, 48, -48].map((dx) => ({ dx, dy })),
    );
    offsets.set(
      item,
      item.at.map(([, x, lane = item.lane]) => {
        const box = ({ dx, dy }: Offset): Box => {
          const cx = Math.min(
              Math.max(X(x) + dx, width / 2 + 2),
              w - width / 2 - 2,
            ),
            cy = Y(lane) + dy;
          return [cx - width / 2 - 2, cy - 12, cx + width / 2 + 2, cy + 12];
        };
        const spot =
          spots.find((at) => {
            const b = box(at);
            return (
              b[1] >= 0 &&
              b[3] <= h &&
              ![...boxes, ...taken].some((o) => meets(b, o))
            );
          }) || spots[0];
        own.push(box(spot));
        return spot;
      }),
    );
    taken.push(...own);
  }
  return { offsets, boxes: taken };
}
// A label goes to the free spot closest to where the scene puts it: its own side of the lane first, then a little further
// out, then the other side, sliding along the lane as needed. A label with no free spot is left out, never drawn over the
// history; the caption and the text version carry every step.
function placeLabels(
  ctx: CanvasRenderingContext2D,
  spec: CompiledScene,
  boxes: Box[],
  X: Position,
  Y: LanePosition,
  w: number,
  h: number,
  gutter: number,
) {
  const placed = new Map<TextItem, LabelSpot>(),
    free = (b: Box) =>
      b[0] >= gutter &&
      b[2] <= w - 2 &&
      b[1] >= 2 &&
      b[3] <= h - 2 &&
      !boxes.some((o) => meets(b, o));
  ctx.font = `12px ${token('--sans')}`;
  for (const item of spec.items) {
    if (item.kind !== 'text') continue;
    const width = ctx.measureText(item.text).width,
      side = item.above ? -1 : 1,
      spots = [];
    for (const [flip, out] of [
      [1, 16],
      [1, 24],
      [1, 32],
      [1, 44],
      [-1, 16],
      [-1, 24],
      [-1, 32],
      [-1, 44],
    ])
      for (const dx of [
        0, 12, -12, 24, -24, 40, -40, 64, -64, 96, -96, 140, -140, 200, -200,
        280, -280,
      ])
        spots.push({
          dy: side * flip * out,
          dx,
          cost: Math.abs(dx) + (out - 16) * 2 + (flip < 0 ? 60 : 0),
        });
    spots.sort((a, b) => a.cost - b.cost);
    const at = ({ dx, dy }: Offset): LabelSpot => {
      const x = X(item.x) + dx,
        y = Y(item.lane) + dy,
        left =
          item.align === 'center'
            ? x - width / 2
            : item.align === 'right'
              ? x - width
              : x;
      return { x, y, b: [left - 3, y - 9, left + width + 3, y + 9] };
    };
    const spot = spots.map(at).find((s) => free(s.b));
    if (spot) {
      boxes.push(spot.b);
      placed.set(item, spot);
    }
  }
  return placed;
}
function drawScene(
  ctx: CanvasRenderingContext2D,
  spec: CompiledScene,
  w: number,
  h: number,
  t: number,
) {
  const ink = token('--ink'),
    muted = token('--muted'),
    paper = token('--surface'),
    font = token('--sans');
  const index = Object.fromEntries(spec.lanes.map((l, i) => [l.id, i])),
    laneOf = (id: string) => spec.lanes[index[id]];
  ctx.clearRect(0, 0, w, h);
  ctx.font = `600 13px ${font}`;
  const gutter =
    Math.ceil(
      Math.max(
        ...spec.lanes.flatMap((l) => [
          ctx.measureText(l.name).width,
          l.sub ? (ctx.measureText(l.sub).width * 11) / 13 : 0,
        ]),
      ),
    ) + 16;
  const pad = 16,
    gap = (h - 68) / Math.max(1, spec.lanes.length - 1);
  const X = (f: number) => gutter + pad + f * (w - gutter - 2 * pad),
    Y = (id: string) =>
      spec.lanes.length === 1 ? h / 2 : 34 + index[id] * gap;
  const r = 4.5,
    stroke = 2,
    key = `${w}x${h}`;
  if (spec.layoutKey !== key) {
    // computed once per size from the finished scene, so a chip or label never jumps while the scene plays
    const marks = sceneBoxes(spec, X, Y, r, stroke),
      chips = placeChips(ctx, spec, marks, X, Y, w, h, `600 11.5px ${font}`),
      lanes = spec.lanes.map((l): Box => [
        0,
        Y(l.id) - 16,
        gutter,
        Y(l.id) + 16,
      ]);
    spec.offsets = chips.offsets;
    spec.layout = placeLabels(
      ctx,
      spec,
      [...marks, ...chips.boxes, ...lanes],
      X,
      Y,
      w,
      h,
      gutter,
    );
    spec.layoutKey = key;
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.textBaseline = 'middle';
  for (const item of spec.items) {
    if (item.kind === 'line' || item.kind === 'curve') {
      const p = easeInOut(portion(t, item.t0, item.t1));
      if (!p) continue;
      ctx.globalAlpha = soft(item, t);
      ctx.strokeStyle = laneOf(
        item.kind === 'line' ? item.lane : item.to,
      ).color;
      ctx.lineWidth = stroke;
      ctx.beginPath();
      if (item.kind === 'line') {
        const y = Y(item.lane),
          x1 = X(item.x1);
        ctx.moveTo(x1, y);
        ctx.lineTo(x1 + (X(item.x2) - x1) * p, y);
      } else {
        const x1 = X(item.x1),
          y1 = Y(item.from),
          x2 = X(item.x2),
          y2 = Y(item.to),
          n = 24;
        for (let i = 0; i <= n; i++) {
          const u = (i / n) * p,
            m = u * u * (3 - 2 * u);
          const x = x1 + (x2 - x1) * u,
            y = y1 + (y2 - y1) * m;
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        } // horizontal tangents at both ends
      }
      ctx.stroke();
    } else if (item.kind === 'dot') {
      const p = easeOut(portion(t, item.t, item.t + 0.3));
      if (!p) continue;
      ctx.globalAlpha = soft(item, t);
      ctx.fillStyle = laneOf(item.lane).color;
      ctx.beginPath();
      ctx.arc(X(item.x), Y(item.lane), r * p, 0, Math.PI * 2);
      ctx.fill();
    } else if (item.kind === 'head') {
      // a branch head with no commit of its own: an open circle on the lane
      const p = easeOut(portion(t, item.t, item.t + 0.3));
      if (!p) continue;
      ctx.globalAlpha = soft(item, t);
      ctx.strokeStyle = laneOf(item.lane).color;
      ctx.fillStyle = paper;
      ctx.lineWidth = stroke;
      ctx.beginPath();
      ctx.arc(X(item.x), Y(item.lane), (r + 1) * p, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (item.kind === 'read' || item.kind === 'write') {
      // rows read (open diamonds) or written (squares), drawn just under the head they touch
      const p = easeOut(portion(t, item.t, item.t + 0.35));
      if (!p) continue;
      ctx.globalAlpha = p;
      ctx.strokeStyle = ctx.fillStyle = laneOf(item.lane).color;
      ctx.lineWidth = 1.5;
      for (let i = 0; i < item.n; i++) {
        const x = X(item.x) + (i - (item.n - 1) / 2) * 11,
          y = Y(item.lane) + 20;
        ctx.beginPath();
        if (item.kind === 'read') {
          ctx.moveTo(x, y - 4.5);
          ctx.lineTo(x + 4.5, y);
          ctx.lineTo(x, y + 4.5);
          ctx.lineTo(x - 4.5, y);
          ctx.closePath();
          ctx.stroke();
        } else ctx.fillRect(x - 4, y - 4, 8, 8);
      }
    }
  }
  for (const item of spec.items) {
    if (item.kind !== 'text') continue;
    const a = portion(t, item.t, item.t + 0.35);
    if (!a) continue;
    const spot = spec.layout.get(item);
    if (!spot) continue;
    ctx.globalAlpha = a;
    ctx.fillStyle = muted;
    ctx.font = `12px ${font}`;
    ctx.textAlign = item.align;
    ctx.fillText(item.text, spot.x, spot.y);
  }
  for (const item of spec.items) {
    if (item.kind !== 'ref') continue;
    let a = portion(t, item.at[0][0] - 0.25, item.at[0][0]);
    if (item.end !== undefined) a *= 1 - portion(t, item.end, item.end + 0.35);
    if (!a) continue;
    const offsets = spec.offsets.get(item)!,
      keys = item.at.map(([time, x, lane = item.lane], k) => ({
        time,
        lane,
        x: X(x) + offsets[k].dx,
        y: Y(lane) + offsets[k].dy,
      })),
      next = keys.findIndex((k) => k.time > t),
      i = next === -1 ? keys.length : next;
    const from = keys[Math.max(0, i - 1)],
      to = keys[Math.min(keys.length - 1, i)],
      p =
        i === 0 || i === keys.length
          ? 1
          : easeInOut(portion(t, from.time, to.time));
    const x = from.x + (to.x - from.x) * p,
      cy = from.y + (to.y - from.y) * p; // the chip's center: beside its commit, as placed for this size
    ctx.font = `600 11.5px ${font}`;
    const width = ctx.measureText(item.name).width + 14,
      height = 20;
    const cx = Math.min(Math.max(x, width / 2 + 2), w - width / 2 - 2); // the chip, border included, stays inside the canvas; the commit it names does not move
    ctx.globalAlpha = a;
    ctx.fillStyle = paper;
    ctx.strokeStyle = laneOf(to.lane).color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.roundRect(cx - width / 2, cy - height / 2, width, height, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    ctx.fillText(item.name, cx, cy);
  }
  for (const lane of spec.lanes) {
    const a = portion(t, lane.start - 0.2, lane.start + 0.1);
    if (!a) continue;
    ctx.globalAlpha = a;
    ctx.textAlign = 'right';
    ctx.fillStyle = ink;
    ctx.font = `600 13px ${font}`;
    ctx.fillText(lane.name, gutter - 8, Y(lane.id) - (lane.sub ? 7 : 0));
    if (lane.sub) {
      ctx.fillStyle = muted;
      ctx.font = `11px ${font}`;
      ctx.fillText(lane.sub, gutter - 8, Y(lane.id) + 8);
    }
  }
  ctx.globalAlpha = 1;
}

const played = new Set<string>();
export function Scene({
  spec,
  alt,
  fallback,
}: {
  spec: SceneSpec;
  alt: string;
  fallback?: ReactNode;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let context: CanvasRenderingContext2D | null;
    // Browsers without Canvas support must retain the existing text/image fallback.
    try {
      context = canvas.getContext('2d');
    } catch {
      context = null;
    }
    if (!context) {
      setUnavailable(true);
      return;
    }
    const ctx = context,
      compiled = compileScene(spec),
      motion = matchMedia('(prefers-reduced-motion: reduce)');
    let disposed = false,
      raf = 0,
      elapsed = 0,
      started = 0,
      visible = false,
      done = motion.matches || played.has(alt);
    const draw = () => {
      const width = canvas.parentElement?.clientWidth || 640,
        height = 68 + Math.max(1, compiled.lanes.length - 1) * 76,
        dpr = devicePixelRatio || 1;
      if (
        canvas.width !== Math.round(width * dpr) ||
        canvas.height !== Math.round(height * dpr)
      ) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawScene(ctx, compiled, width, height, done ? SCENE_SECONDS : elapsed);
    };
    const pause = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const frame = (now: number) => {
      elapsed = (now - started) / 1000;
      raf = 0;
      if (elapsed >= SCENE_SECONDS) {
        done = true;
        played.add(alt);
      } else raf = requestAnimationFrame(frame);
      draw();
    };
    const play = () => {
      if (!done && !raf && visible && !document.hidden) {
        started = performance.now() - elapsed * 1000;
        raf = requestAnimationFrame(frame);
      }
    };
    const onVisibility = () => {
      if (document.hidden) pause();
      else play();
    };
    const onMotion = () => {
      if (motion.matches) {
        pause();
        done = true;
        played.add(alt);
        draw();
      }
    };
    const resize = new ResizeObserver(draw);
    resize.observe(canvas.parentElement ?? canvas);
    const intersection = new IntersectionObserver(
      (entries) => {
        visible = entries.some((entry) => entry.isIntersecting);
        if (visible) play();
        else pause();
      },
      { threshold: 0.2 },
    );
    if (!done) intersection.observe(canvas);
    motion.addEventListener('change', onMotion);
    document.addEventListener('visibilitychange', onVisibility);
    void document.fonts.ready.then(() => {
      if (!disposed) {
        compiled.layoutKey = null;
        draw();
      }
    });
    draw();
    return () => {
      disposed = true;
      pause();
      resize.disconnect();
      intersection.disconnect();
      motion.removeEventListener('change', onMotion);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [spec, alt]);
  return unavailable ? (
    <>{fallback ?? <p className="scene-fallback">{alt}</p>}</>
  ) : (
    <canvas
      ref={canvasRef}
      className="workflow-scene"
      role="img"
      aria-label={alt}
    />
  );
}
