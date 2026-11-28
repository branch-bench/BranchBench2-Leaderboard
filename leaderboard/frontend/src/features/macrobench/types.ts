import type { PublishedRecord } from '../../data/types';

export type WorkflowKey = string;
export const OUTCOME_STATUSES = [
  'verified',
  'incomplete',
  'failed',
  'timed_out',
] as const;
export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number] | 'unverified';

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

export type StorageScope = 'database' | 'server' | 'project';

export interface StoragePoints {
  readonly after_setup?: number | null;
  readonly before_delete?: number | null;
  readonly after_workflow?: number | null;
  readonly after_gc?: number | null;
  readonly before_cleanup?: number | null;
  readonly after_cleanup?: number | null;
  readonly [key: string]: number | null | undefined;
}

export interface StorageEvidence {
  readonly unit?: string;
  readonly scope?: string;
  readonly points?: StoragePoints;
  readonly gc?: {
    readonly status?: string;
    readonly latency_sec?: number;
    readonly error?: string;
  };
  readonly after_setup?: number | null;
  readonly before_delete?: number | null;
  readonly after_workflow?: number | null;
  readonly after_gc?: number | null;
  readonly before_cleanup?: number | null;
  readonly after_cleanup?: number | null;
}

export interface ImplementationEvidence {
  readonly verbs?: Readonly<Record<string, string>>;
  readonly notes?: Readonly<Record<string, string>>;
}

export interface WorkerTimeEvidence {
  readonly branch_sec: number;
  readonly data_sec: number;
  readonly total_sec: number;
  readonly spine_sec?: number;
}

export interface AttemptEvidence {
  readonly status?: string;
  readonly elapsed_sec?: number;
  readonly timed_out?: boolean;
  readonly native_only?: boolean;
  readonly workflow_supported?: boolean;
  readonly unsupported_ops?: readonly string[];
  readonly storage?: StorageEvidence | null;
  readonly implementation?: ImplementationEvidence | null;
  readonly worker_time?: WorkerTimeEvidence | null;
  readonly [key: string]: unknown;
}

export interface Attempt {
  readonly attempt_id: string;
  readonly date: string;
  readonly source: string;
  readonly config_sha256?: string;
  readonly base_config_sha256?: string;
  readonly effective?: Readonly<Record<string, unknown>> | null;
  readonly outcome: Outcome;
  readonly evidence?: AttemptEvidence | null;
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
  readonly engine_commit?: string;
  readonly engine?: {
    readonly commit?: string;
  };
  readonly started: string;
  readonly finished?: string;
  readonly source_sha256?: string;
  readonly lock_sha256?: string;
  readonly python?: string;
  readonly platform?: string;
  readonly attempts: Readonly<Record<WorkflowKey, Attempt>>;
}

/**
 * One run of an imported archive: a summary the engine wrote on its own, without the leaderboard runner. It has
 * no hardware, database version, engine revision or cleanup verdict.
 */
export interface ArchiveRun {
  readonly archive: string;
  readonly source: string;
  readonly backend: string;
  readonly folder: string | null;
  readonly system: string;
  readonly scenario: WorkflowKey;
  readonly elapsed_sec: number;
  readonly evidence: AttemptEvidence;
  /** The recorded reasons the leaderboard cannot verify the run. */
  readonly unverified: readonly string[];
}

export interface ArchiveRow {
  readonly id: string;
  readonly system: string;
  readonly runs: ReadonlyMap<WorkflowKey, ArchiveRun>;
}

export type TimetableRow = MacroRecord | ArchiveRow;

export interface VerbRepetition {
  readonly status?: string;
  readonly latency?: number;
  readonly storage_delta?: number;
  readonly deferred_delta?: number;
  readonly error?: string;
}

export interface VerbQuantiles {
  readonly n?: number;
  readonly mean?: number;
  readonly p50?: number;
  readonly p10?: number;
  readonly p90?: number;
  readonly min?: number;
  readonly max?: number;
}

export interface VerbPoint {
  readonly id: string;
  readonly status: string;
  readonly verb?: string;
  readonly params?: Readonly<Record<string, number>>;
  readonly reps?: readonly VerbRepetition[];
  readonly unsupported?: string;
  readonly errors?: readonly string[];
  readonly latency?: VerbQuantiles;
  readonly storage?: VerbQuantiles;
  readonly deferred?: VerbQuantiles;
  /** Timed repetitions that did not succeed. */
  readonly failed?: number;
}

export interface VerbRecord extends PublishedRecord {
  readonly run_id: string;
  readonly date: string;
  readonly started?: string;
  readonly scale: number;
  readonly native_only: boolean;
  readonly verbs: readonly string[];
  readonly axes: readonly string[] | null;
  readonly reps: number;
  readonly warmup: number;
  readonly engine_commit: string;
  readonly commit: string;
  readonly lock_sha256?: string;
  readonly python?: string;
  readonly setup_storage_bytes?: number | null;
  readonly points: readonly VerbPoint[];
}

export interface MacroGroup {
  readonly group: string;
  readonly rows: readonly MacroRecord[];
  readonly nativeOnly?: boolean;
}

export type BranchTone = 'main' | 'branch' | 'operation';
export type BranchNodeKind =
  'start' | 'main' | 'branch' | 'read' | 'deleted' | 'conflict';

export type BranchMark =
  | {
      readonly kind: 'path';
      readonly d: string;
      readonly from: number;
      readonly to: number;
      readonly tone: BranchTone;
      readonly weight?: 'heavy';
      readonly line?: 'dash' | 'dot';
      readonly arrow?: true;
    }
  | {
      readonly kind: 'node';
      readonly x: number;
      readonly y: number;
      readonly at: number;
      readonly node: BranchNodeKind;
    }
  | {
      readonly kind: 'label';
      readonly x: number;
      readonly y: number;
      readonly at: number;
      readonly text: string;
      readonly anchor?: 'start' | 'middle' | 'end';
      readonly variant?: 'phase' | 'variable' | 'ellipsis';
    };

/** A hand-authored small instance of one branch shape from Figure 1. */
export interface BranchSpec {
  readonly width: number;
  readonly height: number;
  readonly marks: readonly BranchMark[];
}

export interface StackSummary {
  readonly value: string;
  readonly sub: string;
  readonly absent?: boolean;
  readonly parts?: readonly (readonly [string, number, string])[];
  readonly total?: number;
}
