import type { PublishedRecord } from '../../data/types';

export type WorkflowKey = string;
export const OUTCOME_STATUSES = [
  'verified',
  'incomplete',
  'failed',
  'timed_out',
] as const;
export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];
export type Status = OutcomeStatus | 'not_applicable';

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

export interface WorkCounts {
  readonly expected: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface CheckResult {
  readonly name: string;
  readonly passed: boolean | null;
  readonly detail?: string;
}

export interface CheckCounts {
  readonly enabled: boolean;
  readonly checked: number;
  readonly passed: number;
  readonly failed: number;
  readonly not_applicable: number;
  readonly results: readonly CheckResult[];
}

export interface OperationCounts {
  readonly ok: number;
  readonly failed: number;
  readonly unsupported: number;
  readonly ok_seconds: number;
}

export interface WorkerTime {
  readonly branch_sec: number;
  readonly data_sec: number;
  readonly total_sec: number;
}

export interface MacroGroup {
  readonly group: string;
  readonly rows: readonly MacroRecord[];
  readonly nativeOnly?: boolean;
}

export interface StackSummary {
  readonly value: string;
  readonly sub: string;
  readonly absent?: boolean;
  readonly parts?: readonly (readonly [string, number, string])[];
  readonly total?: number;
}
