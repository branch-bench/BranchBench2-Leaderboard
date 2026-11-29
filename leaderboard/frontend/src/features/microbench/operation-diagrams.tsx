import { clsx } from 'clsx';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Icon } from '../../components/icon';
import type { BranchOperation } from './operations';

type DagTone = 'main' | 'branch' | 'op';
type DagDotTone = 'start' | 'main' | 'branch' | 'accent';
type DagNoteTone = 'muted' | 'branch' | 'ink' | 'bad';

export interface OperationDiagramMeta {
  readonly caption: string;
  readonly alt: string;
}

/** Plain-English captions and screen-reader descriptions for the eight branch operations. */
export const OPERATION_DIAGRAM_META: Readonly<
  Record<BranchOperation, OperationDiagramMeta>
> = {
  branch: {
    caption: 'Forks a side branch from head',
    alt: 'Main has three commits; a purple side branch forks from main to a new branch head.',
  },
  commit: {
    caption: 'Appends one commit snapshot to head',
    alt: 'Pending writes on the branch commit as a new immutable snapshot node at head.',
  },
  reset: {
    caption: 'Rewinds head and discards later commits',
    alt: 'A dashed arrow rewinds branch head to an earlier commit while the two later commits fade as discarded.',
  },
  diff: {
    caption: 'Compares two diverged states directly',
    alt: 'Main and a side branch diverge from a shared base; a dotted line compares their two tips without changing history.',
  },
  merge: {
    caption: 'Combines side branch into main',
    alt: 'Main and a diverged side branch rejoin at a new merge commit on main.',
  },
  rebase: {
    caption: 'Replays side commits onto new base',
    alt: 'Side-branch commits off an older commit replay onto the advanced main head while the old side commits fade.',
  },
  revert: {
    caption: 'Appends inverse commit, keeps history',
    alt: 'A dashed arc references commit A while a new inverse commit appends after commit B without discarding earlier commits.',
  },
  delete: {
    caption: 'Removes branch ref and marks deleted',
    alt: 'A cross marks the side branch deleted and the side branch fades while main stays intact.',
  },
};

const timing = (delaySec: number, durationSec?: number): CSSProperties =>
  durationSec === undefined
    ? ({ '--d': `${delaySec.toFixed(2)}s` } as CSSProperties)
    : ({
        '--d': `${delaySec.toFixed(2)}s`,
        '--t': `${durationSec.toFixed(2)}s`,
      } as CSSProperties);

/** Compact key for the static commit-DAG silhouettes in the Overview operation strip. */
export function OperationDagKey() {
  return (
    <ul className="micro-dag-key" aria-label="Branch operation diagram key">
      <li className="micro-dag-key-item">
        <svg viewBox="0 0 18 10" width="18" height="10" aria-hidden="true">
          <line
            className="micro-dag-seg is-main"
            x1="1"
            y1="5"
            x2="17"
            y2="5"
          />
        </svg>
        <span>Main</span>
      </li>
      <li className="micro-dag-key-item">
        <svg viewBox="0 0 18 10" width="18" height="10" aria-hidden="true">
          <line
            className="micro-dag-seg is-branch"
            x1="1"
            y1="5"
            x2="17"
            y2="5"
          />
        </svg>
        <span>Side branch</span>
      </li>
      <li className="micro-dag-key-item">
        <svg viewBox="0 0 18 10" width="18" height="10" aria-hidden="true">
          <line
            className="micro-dag-seg is-op is-dash"
            x1="1"
            y1="5"
            x2="17"
            y2="5"
          />
        </svg>
        <span>Operation</span>
      </li>
    </ul>
  );
}

function glyphBody(operation: BranchOperation): ReactNode {
  switch (operation) {
    case 'branch':
      return (
        <>
          <path className="micro-dag-seg is-main" d="M14 29 H72" />
          <path
            className="micro-dag-seg is-branch"
            d="M50 29 C64 29 66 12 80 12 H100"
          />
          <circle className="micro-dag-dot is-start" cx="14" cy="29" r="3" />
          <circle className="micro-dag-dot is-main" cx="50" cy="29" r="2.8" />
          <circle className="micro-dag-dot is-main" cx="72" cy="29" r="2.8" />
          <circle className="micro-dag-dot is-branch" cx="80" cy="12" r="2.8" />
          <circle
            className="micro-dag-dot is-branch"
            cx="100"
            cy="12"
            r="2.8"
          />
        </>
      );
    case 'commit':
      return (
        <>
          <path className="micro-dag-seg is-main" d="M16 20 H66" />
          <path className="micro-dag-seg is-branch" d="M66 20 H98" />
          <circle className="micro-dag-dot is-start" cx="16" cy="20" r="3" />
          <circle className="micro-dag-dot is-main" cx="42" cy="20" r="2.8" />
          <circle className="micro-dag-dot is-main" cx="66" cy="20" r="2.8" />
          <circle className="micro-dag-halo" cx="98" cy="20" r="6" />
          <circle className="micro-dag-dot is-accent" cx="98" cy="20" r="3.2" />
        </>
      );
    case 'reset':
      return (
        <>
          <path className="micro-dag-seg is-main" d="M14 26 H44" />
          <path className="micro-dag-seg is-main is-dim" d="M44 26 H100" />
          <path
            className="micro-dag-seg is-op is-dash"
            d="M98 20 C84 5 58 5 47 20"
          />
          <path className="micro-dag-arrow" d="M44 22 L46 15 L51 19 Z" />
          <circle className="micro-dag-dot is-start" cx="14" cy="26" r="3" />
          <circle className="micro-dag-dot is-main" cx="44" cy="26" r="3" />
          <circle
            className="micro-dag-dot is-main is-dim"
            cx="72"
            cy="26"
            r="2.6"
          />
          <circle
            className="micro-dag-dot is-main is-dim"
            cx="100"
            cy="26"
            r="2.6"
          />
        </>
      );
    case 'diff':
      return (
        <>
          <path className="micro-dag-seg is-main" d="M18 20 L48 30 H88" />
          <path className="micro-dag-seg is-branch" d="M18 20 L48 10 H88" />
          <path className="micro-dag-seg is-op is-dot" d="M88 13 V27" />
          <circle className="micro-dag-dot is-start" cx="18" cy="20" r="3" />
          <circle className="micro-dag-dot is-main" cx="56" cy="30" r="2.6" />
          <circle className="micro-dag-dot is-main" cx="88" cy="30" r="2.8" />
          <circle className="micro-dag-dot is-branch" cx="56" cy="10" r="2.6" />
          <circle className="micro-dag-dot is-branch" cx="88" cy="10" r="2.8" />
        </>
      );
    case 'merge':
      return (
        <>
          <path className="micro-dag-seg is-main" d="M14 28 H100" />
          <path
            className="micro-dag-seg is-branch"
            d="M32 28 C44 28 46 11 58 11 H72 C84 11 86 28 97 28"
          />
          <circle className="micro-dag-dot is-start" cx="14" cy="28" r="3" />
          <circle className="micro-dag-dot is-main" cx="32" cy="28" r="2.6" />
          <circle className="micro-dag-dot is-main" cx="64" cy="28" r="2.6" />
          <circle className="micro-dag-dot is-branch" cx="58" cy="11" r="2.6" />
          <circle className="micro-dag-dot is-branch" cx="74" cy="11" r="2.6" />
          <circle className="micro-dag-dot is-main" cx="100" cy="28" r="3.2" />
        </>
      );
    case 'rebase':
      return (
        <>
          <path className="micro-dag-seg is-main" d="M14 29 H62" />
          <path
            className="micro-dag-seg is-branch is-dim"
            d="M14 29 C24 29 26 12 36 12 H52"
          />
          <circle
            className="micro-dag-dot is-branch is-dim"
            cx="36"
            cy="12"
            r="2.4"
          />
          <circle
            className="micro-dag-dot is-branch is-dim"
            cx="52"
            cy="12"
            r="2.4"
          />
          <path
            className="micro-dag-seg is-op is-dash"
            d="M55 11 C64 5 72 5 79 11"
          />
          <path
            className="micro-dag-seg is-branch"
            d="M62 29 C72 29 74 12 84 12 H102"
          />
          <circle className="micro-dag-dot is-start" cx="14" cy="29" r="3" />
          <circle className="micro-dag-dot is-main" cx="38" cy="29" r="2.6" />
          <circle className="micro-dag-dot is-main" cx="62" cy="29" r="2.8" />
          <circle className="micro-dag-dot is-branch" cx="84" cy="12" r="2.6" />
          <circle
            className="micro-dag-dot is-branch"
            cx="102"
            cy="12"
            r="2.6"
          />
        </>
      );
    case 'revert':
      return (
        <>
          <path className="micro-dag-seg is-main" d="M14 28 H100" />
          <path
            className="micro-dag-seg is-op is-dash"
            d="M44 22 C58 5 84 5 97 22"
          />
          <path className="micro-dag-arrow" d="M99 24 L92 20 L97 16 Z" />
          <circle className="micro-dag-dot is-start" cx="14" cy="28" r="3" />
          <circle className="micro-dag-dot is-main" cx="44" cy="28" r="2.8" />
          <circle className="micro-dag-dot is-main" cx="72" cy="28" r="2.8" />
          <circle
            className="micro-dag-dot is-accent"
            cx="100"
            cy="28"
            r="3.2"
          />
        </>
      );
    case 'delete':
      return (
        <>
          <path className="micro-dag-seg is-main" d="M14 29 H86" />
          <path
            className="micro-dag-seg is-branch is-dim"
            d="M40 29 C52 29 54 12 66 12 H88"
          />
          <circle
            className="micro-dag-dot is-branch is-dim"
            cx="66"
            cy="12"
            r="2.5"
          />
          <circle
            className="micro-dag-dot is-branch is-dim"
            cx="88"
            cy="12"
            r="2.5"
          />
          <path className="micro-dag-del" d="M95 8 L103 16 M103 8 L95 16" />
          <circle className="micro-dag-dot is-start" cx="14" cy="29" r="3" />
          <circle className="micro-dag-dot is-main" cx="40" cy="29" r="2.8" />
          <circle className="micro-dag-dot is-main" cx="86" cy="29" r="2.8" />
        </>
      );
    default: {
      const unknown: never = operation;
      throw new Error(`Unknown branch operation ${String(unknown)}`);
    }
  }
}

/** Decorative static commit-DAG silhouette for one card in the Overview 1x8 operation strip. */
export function OperationDagGlyph({
  operation,
}: {
  readonly operation: BranchOperation;
}) {
  return (
    <svg
      className="micro-mini-svg micro-dag-glyph"
      viewBox="0 0 116 40"
      aria-hidden="true"
      focusable="false"
    >
      {glyphBody(operation)}
    </svg>
  );
}

const segClass = (tone: DagTone, extra?: string) =>
  clsx('micro-dag-seg', `is-${tone}`, extra);

const dotClass = (tone: DagDotTone, extra?: string) =>
  clsx('micro-dag-dot', `is-${tone}`, extra);

const noteClass = (tone: DagNoteTone, extra?: string) =>
  clsx('micro-dag-note', tone !== 'muted' && `is-${tone}`, extra);

function animatedBody(
  operation: BranchOperation,
  markerBase: string,
): ReactNode {
  const opArrow = `url(#${markerBase}-op)`;
  const branchArrow = `url(#${markerBase}-b)`;
  switch (operation) {
    case 'branch':
      return (
        <>
          <path className={segClass('main')} d="M24 52 H164" />
          <circle className={dotClass('start')} cx="24" cy="52" r="4.5" />
          <circle className={dotClass('main')} cx="76" cy="52" r="3.8" />
          <circle className={dotClass('main')} cx="128" cy="52" r="3.8" />
          <circle className={dotClass('main')} cx="164" cy="52" r="3.8" />
          <text className={noteClass('muted')} x="24" y="68">
            main
          </text>
          <path
            className={segClass('branch', 'micro-dag-draw')}
            style={timing(0.18, 0.55)}
            d="M128 52 C154 52 158 24 186 24 H238"
          />
          <circle
            className={dotClass('branch', 'micro-dag-land')}
            style={timing(0.52)}
            cx="186"
            cy="24"
            r="3.8"
          />
          <circle
            className="micro-dag-halo micro-dag-appear"
            style={timing(0.74)}
            cx="238"
            cy="24"
            r="7.5"
          />
          <circle
            className={dotClass('branch', 'micro-dag-land')}
            style={timing(0.72)}
            cx="238"
            cy="24"
            r="4"
          />
          <text
            className={noteClass('branch', 'micro-dag-appear')}
            style={timing(0.78)}
            x="238"
            y="12"
            textAnchor="middle"
          >
            new branch
          </text>
        </>
      );
    case 'commit':
      return (
        <>
          <path className={segClass('main')} d="M26 42 H150" />
          <circle className={dotClass('start')} cx="26" cy="42" r="4.5" />
          <circle className={dotClass('main')} cx="88" cy="42" r="3.8" />
          <circle className={dotClass('main')} cx="150" cy="42" r="3.8" />
          <text
            className={noteClass('muted')}
            x="150"
            y="60"
            textAnchor="middle"
          >
            prev head
          </text>
          <path
            className={segClass('op', 'is-dash is-faint')}
            d="M154 42 H214"
          />
          <path
            className={segClass('main', 'micro-dag-draw')}
            style={timing(0.2, 0.45)}
            d="M150 42 H218"
          />
          <circle
            className="micro-dag-halo micro-dag-appear"
            style={timing(0.65)}
            cx="218"
            cy="42"
            r="8"
          />
          <circle
            className={dotClass('accent', 'micro-dag-land')}
            style={timing(0.62)}
            cx="218"
            cy="42"
            r="4.4"
          />
          <text
            className={noteClass('ink', 'micro-dag-appear')}
            style={timing(0.7)}
            x="218"
            y="25"
            textAnchor="middle"
          >
            snapshot saved
          </text>
        </>
      );
    case 'reset':
      return (
        <>
          <path className={segClass('main')} d="M26 52 H92" />
          <path
            className={segClass('main', 'micro-dag-fade')}
            style={timing(0.58)}
            d="M92 52 H224"
          />
          <circle className={dotClass('start')} cx="26" cy="52" r="4.5" />
          <circle className={dotClass('main')} cx="92" cy="52" r="4" />
          <circle
            className={dotClass('main', 'micro-dag-fade')}
            style={timing(0.58)}
            cx="158"
            cy="52"
            r="3.8"
          />
          <circle
            className={dotClass('main', 'micro-dag-fade')}
            style={timing(0.58)}
            cx="224"
            cy="52"
            r="3.8"
          />
          <path
            className={segClass('op', 'is-dash micro-dag-appear')}
            style={timing(0.22)}
            d="M222 44 C196 12 122 12 96 42"
            markerEnd={opArrow}
          />
          <circle
            className="micro-dag-halo micro-dag-appear"
            style={timing(0.55)}
            cx="92"
            cy="52"
            r="8"
          />
          <text
            className={noteClass('ink', 'micro-dag-appear')}
            style={timing(0.58)}
            x="92"
            y="69"
            textAnchor="middle"
          >
            new head
          </text>
          <text
            className={noteClass('bad', 'micro-dag-appear')}
            style={timing(0.66)}
            x="191"
            y="69"
            textAnchor="middle"
          >
            discarded
          </text>
        </>
      );
    case 'diff':
      return (
        <>
          <path
            className={segClass('main')}
            d="M28 40 C58 40 62 56 92 56 H184"
          />
          <path
            className={segClass('branch')}
            d="M28 40 C58 40 62 22 92 22 H184"
          />
          <circle className={dotClass('start')} cx="28" cy="40" r="4.5" />
          <circle className={dotClass('main')} cx="122" cy="56" r="3.6" />
          <circle className={dotClass('main')} cx="184" cy="56" r="4" />
          <circle className={dotClass('branch')} cx="122" cy="22" r="3.6" />
          <circle className={dotClass('branch')} cx="184" cy="22" r="4" />
          <text className={noteClass('muted')} x="92" y="70">
            state A
          </text>
          <text className={noteClass('branch')} x="92" y="13">
            state B
          </text>
          <path
            className={segClass('op', 'is-dot micro-dag-appear')}
            style={timing(0.22)}
            d="M184 27 V51"
          />
          <circle
            className="micro-dag-halo micro-dag-appear"
            style={timing(0.35)}
            cx="184"
            cy="22"
            r="7.5"
          />
          <circle
            className="micro-dag-halo micro-dag-appear"
            style={timing(0.35)}
            cx="184"
            cy="56"
            r="7.5"
          />
          <text
            className={noteClass('ink', 'micro-dag-appear')}
            style={timing(0.48)}
            x="198"
            y="43"
          >
            row &amp; schema diff
          </text>
        </>
      );
    case 'merge':
      return (
        <>
          <path className={segClass('main')} d="M24 52 H152" />
          <path
            className={segClass('branch')}
            d="M62 52 C84 52 88 22 112 22 H154"
          />
          <circle className={dotClass('start')} cx="24" cy="52" r="4.5" />
          <circle className={dotClass('main')} cx="62" cy="52" r="3.6" />
          <circle className={dotClass('main')} cx="152" cy="52" r="3.6" />
          <circle className={dotClass('branch')} cx="112" cy="22" r="3.6" />
          <circle className={dotClass('branch')} cx="154" cy="22" r="3.6" />
          <path
            className={segClass('main', 'micro-dag-draw')}
            style={timing(0.18, 0.42)}
            d="M152 52 H222"
          />
          <path
            className={segClass('branch', 'micro-dag-appear')}
            style={timing(0.32)}
            d="M158 22 C188 22 192 48 216 51"
            markerEnd={branchArrow}
          />
          <circle
            className="micro-dag-halo micro-dag-appear"
            style={timing(0.65)}
            cx="222"
            cy="52"
            r="8"
          />
          <circle
            className={dotClass('main', 'micro-dag-land')}
            style={timing(0.62)}
            cx="222"
            cy="52"
            r="4.4"
          />
          <text
            className={noteClass('ink', 'micro-dag-appear')}
            style={timing(0.72)}
            x="222"
            y="69"
            textAnchor="middle"
          >
            merge commit
          </text>
        </>
      );
    case 'rebase':
      return (
        <>
          <path className={segClass('main')} d="M22 54 H146" />
          <path
            className={segClass('branch', 'micro-dag-fade')}
            style={timing(0.68)}
            d="M22 54 C46 54 50 24 72 24 H114"
          />
          <circle className={dotClass('start')} cx="22" cy="54" r="4.5" />
          <circle className={dotClass('main')} cx="84" cy="54" r="3.6" />
          <circle className={dotClass('main')} cx="146" cy="54" r="4" />
          <circle
            className={dotClass('branch', 'micro-dag-fade')}
            style={timing(0.68)}
            cx="72"
            cy="24"
            r="3.6"
          />
          <circle
            className={dotClass('branch', 'micro-dag-fade')}
            style={timing(0.68)}
            cx="114"
            cy="24"
            r="3.6"
          />
          <text
            className={noteClass('muted')}
            x="146"
            y="70"
            textAnchor="middle"
          >
            new base
          </text>
          <path
            className={segClass('op', 'is-dash micro-dag-appear')}
            style={timing(0.22)}
            d="M120 20 C142 8 164 8 184 20"
            markerEnd={opArrow}
          />
          <path
            className={segClass('branch', 'micro-dag-draw')}
            style={timing(0.4, 0.48)}
            d="M146 54 C168 54 172 24 192 24 H240"
          />
          <circle
            className={dotClass('branch', 'micro-dag-land')}
            style={timing(0.68)}
            cx="192"
            cy="24"
            r="3.8"
          />
          <circle
            className={dotClass('branch', 'micro-dag-land')}
            style={timing(0.84)}
            cx="240"
            cy="24"
            r="3.8"
          />
          <text
            className={noteClass('branch', 'micro-dag-appear')}
            style={timing(0.88)}
            x="216"
            y="13"
            textAnchor="middle"
          >
            replayed
          </text>
        </>
      );
    case 'revert':
      return (
        <>
          <path className={segClass('main')} d="M24 52 H152" />
          <circle className={dotClass('start')} cx="24" cy="52" r="4.5" />
          <circle className={dotClass('main')} cx="88" cy="52" r="4" />
          <circle className={dotClass('main')} cx="152" cy="52" r="3.8" />
          <text
            className={noteClass('muted')}
            x="88"
            y="68"
            textAnchor="middle"
          >
            A
          </text>
          <text
            className={noteClass('muted')}
            x="152"
            y="68"
            textAnchor="middle"
          >
            B
          </text>
          <path
            className={segClass('op', 'is-dash micro-dag-appear')}
            style={timing(0.22)}
            d="M90 44 C118 12 186 12 214 42"
            markerEnd={opArrow}
          />
          <path
            className={segClass('main', 'micro-dag-draw')}
            style={timing(0.35, 0.42)}
            d="M152 52 H218"
          />
          <circle
            className="micro-dag-halo micro-dag-appear"
            style={timing(0.74)}
            cx="218"
            cy="52"
            r="8"
          />
          <circle
            className={dotClass('accent', 'micro-dag-land')}
            style={timing(0.72)}
            cx="218"
            cy="52"
            r="4.4"
          />
          <text
            className={noteClass('ink', 'micro-dag-appear')}
            style={timing(0.78)}
            x="218"
            y="68"
            textAnchor="middle"
          >
            ~A (inverse)
          </text>
        </>
      );
    case 'delete':
      return (
        <>
          <path className={segClass('main')} d="M24 52 H196" />
          <path
            className={segClass('branch', 'micro-dag-fade')}
            style={timing(0.45)}
            d="M78 52 C104 52 108 24 134 24 H192"
          />
          <circle className={dotClass('start')} cx="24" cy="52" r="4.5" />
          <circle className={dotClass('main')} cx="78" cy="52" r="3.8" />
          <circle className={dotClass('main')} cx="196" cy="52" r="3.8" />
          <circle
            className={dotClass('branch', 'micro-dag-fade')}
            style={timing(0.45)}
            cx="134"
            cy="24"
            r="3.8"
          />
          <circle
            className={dotClass('branch', 'micro-dag-fade')}
            style={timing(0.45)}
            cx="192"
            cy="24"
            r="3.8"
          />
          <text className={noteClass('muted')} x="24" y="68">
            main
          </text>
          <path
            className="micro-dag-del micro-dag-land"
            style={timing(0.32)}
            d="M206 18 L218 30 M218 18 L206 30"
          />
          <text
            className={noteClass('bad', 'micro-dag-appear')}
            style={timing(0.52)}
            x="226"
            y="28"
          >
            deleted
          </text>
        </>
      );
    default: {
      const unknown: never = operation;
      throw new Error(`Unknown branch operation ${String(unknown)}`);
    }
  }
}

/**
 * Compact animated commit-DAG diagram for individual branch operation tabs.
 * Draws once when the operation changes, never replays when switching condition plots,
 * and falls back to the final static frame under prefers-reduced-motion.
 */
export function OperationDiagram({
  operation,
}: {
  readonly operation: BranchOperation;
}) {
  const ref = useRef<HTMLElement>(null);
  const markerBase = `micro-dag-${useId().replaceAll(':', '')}`;
  const meta = OPERATION_DIAGRAM_META[operation];

  const play = useCallback(() => {
    const figure = ref.current;
    if (!figure) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      figure.classList.remove('play');
      return;
    }
    for (const path of figure.querySelectorAll<SVGPathElement>(
      '.micro-dag-draw',
    )) {
      path.style.setProperty('--len', `${path.getTotalLength().toFixed(1)}px`);
    }
    figure.classList.remove('play');
    void figure.getBoundingClientRect();
    figure.classList.add('play');
  }, []);

  useLayoutEffect(() => {
    if (ref.current?.dataset.operation === operation) play();
  }, [operation, play]);

  return (
    <figure ref={ref} className="micro-op-diagram" data-operation={operation}>
      <figcaption className="micro-op-diagram-head">
        <span className="micro-op-diagram-tag">{meta.caption}</span>
        <button type="button" className="replay micro-op-replay" onClick={play}>
          <Icon kind="replay" />
          Replay
        </button>
      </figcaption>
      <svg
        className="micro-op-diagram-svg"
        viewBox="0 0 280 76"
        role="img"
        aria-label={`${operation} operation diagram`}
      >
        <desc>{meta.alt}</desc>
        <defs>
          <marker
            id={`${markerBase}-op`}
            viewBox="0 0 10 8"
            refX="8"
            refY="4"
            markerWidth="6.5"
            markerHeight="5"
            orient="auto"
          >
            <path className="micro-dag-marker-op" d="M0 0L9 4L0 8Z" />
          </marker>
          <marker
            id={`${markerBase}-b`}
            viewBox="0 0 10 8"
            refX="8"
            refY="4"
            markerWidth="6.5"
            markerHeight="5"
            orient="auto"
          >
            <path className="micro-dag-marker-b" d="M0 0L9 4L0 8Z" />
          </marker>
        </defs>
        {animatedBody(operation, markerBase)}
      </svg>
    </figure>
  );
}
