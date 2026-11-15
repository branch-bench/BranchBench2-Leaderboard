import type { PublishedRecord } from '../../data/types';

export type WorkflowKey = string;
export const OUTCOME_STATUSES = [
  'verified',
  'incomplete',
  'failed',
  'timed_out',
] as const;
export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];

interface OutcomeBase {
  readonly reasons: readonly string[];
  readonly elapsed_sec?: number | null;
  readonly setup_sec?: number | null;
}

export type Outcome = OutcomeBase &
  (
    | { readonly status: 'verified'; readonly completion_sec: number }
    | {
        readonly status: Exclude<OutcomeStatus, 'verified'>;
        readonly completion_sec?: null;
      }
  );

export interface Attempt {
  readonly attempt_id: string;
  readonly date: string;
  readonly source: string;
  readonly config_sha256?: string;
  readonly base_config_sha256?: string;
  readonly outcome: Outcome;
  readonly evidence?: Readonly<Record<string, unknown>> | null;
  readonly cleanup?: Readonly<Record<string, unknown>>;
  readonly child?: {
    readonly ended: string;
    readonly exit_code: number | null;
    readonly deadline_sec: number;
    readonly log_tail?: string;
    readonly error?: string;
  };
}

export interface MacroRecord extends PublishedRecord {
  readonly folder: string;
  readonly campaign_id: string;
  readonly group: string;
  readonly preset: string;
  readonly native_only: boolean;
  readonly commit: string;
  readonly started: string;
  readonly finished?: string;
  readonly source_sha256?: string;
  readonly lock_sha256?: string;
  readonly python?: string;
  readonly platform?: string;
  readonly attempts: Readonly<Record<WorkflowKey, Attempt>>;
}

export interface VerbRecord extends PublishedRecord {
  readonly date: string;
  readonly scale: number;
  readonly native_only?: boolean;
  readonly points?: readonly {
    readonly id: string;
    readonly status: string;
    readonly latency?: { readonly p50?: number };
  }[];
}

export interface MacroGroup {
  readonly group: string;
  readonly rows: readonly MacroRecord[];
  readonly nativeOnly?: boolean;
}

/**
 * One mark of an illustrative branch history. Lanes are rows, numbered from the top, and x runs from 0 to 1 in time order.
 * s draws a lane segment, f a curve from one lane to another, c a commit, e a deleted ref, and n a note.
 */
export type BranchCommand =
  | readonly [
      kind: 's',
      lane: number,
      from: number,
      to: number,
      ghost?: 'ghost',
    ]
  | readonly [
      kind: 'f',
      fromLane: number,
      from: number,
      toLane: number,
      to: number,
      ghost?: 'ghost',
    ]
  | readonly [
      kind: 'c',
      lane: number,
      at: number,
      mark?: 'hollow' | 'ghost' | 'bad',
    ]
  | readonly [kind: 'e', lane: number, at: number]
  | readonly [
      kind: 'n',
      lane: number,
      at: number,
      text: string,
      place?: 'b' | 'be' | 'bm',
    ];

export interface BranchSpec {
  /** The lane drawn in ink; every other lane is a branch. */
  readonly main: number;
  readonly lanes: readonly string[];
  readonly cmd: readonly BranchCommand[];
}

export interface StackSummary {
  readonly value: string;
  readonly sub: string;
  readonly absent?: boolean;
  readonly parts?: readonly (readonly [string, number, string])[];
  readonly total?: number;
}
