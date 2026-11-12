import type { PublishedRecord } from '../../data/types';

export const OPERATION_KEYS = [
  'time_to_first_query',
  'branch_create',
  'branch_connect',
  'read',
  'range_read',
  'insert',
  'update',
  'range_update',
  'load',
  'provision',
] as const;
export type OperationKey = (typeof OPERATION_KEYS)[number];
export const SCORE_KEYS = ['branch', 'data', 'load'] as const;
export type ScoreKey = (typeof SCORE_KEYS)[number];
export type TryMode = 'first' | 'best';
export type Timing = number | null;
export type Tries = readonly [Timing, Timing, Timing];

export interface SuiteRow {
  readonly op: OperationKey;
  readonly batch: number;
}
export interface Suite {
  readonly suite: string;
  readonly seed: number;
  readonly tries: number;
  readonly table: string;
  readonly range_size: number;
  readonly chain_length: number;
  readonly rows: readonly SuiteRow[];
  readonly dataset: {
    readonly path: string;
    readonly sha256: string;
    readonly row_counts: Readonly<Record<string, number>>;
  };
}
export interface MicroRecord extends PublishedRecord {
  readonly date: string;
  readonly run_id?: string;
  readonly suite?: string;
  readonly result: readonly Tries[];
  readonly load_time: Timing;
  readonly provision_time: Timing;
  readonly tuned?: 'yes' | 'no';
  readonly region?: string;
  readonly client_location?: string;
  readonly rtt_ms?: number;
  readonly seed?: number;
  readonly python?: string;
  readonly suite_sha256?: string;
  readonly dataset_sha256?: string;
  readonly lock_sha256?: string;
  readonly service?: Readonly<Record<string, string | number | boolean | null>>;
}
export interface ExcludedMicro {
  readonly system: string;
  readonly machine: string;
  readonly source?: string;
  readonly reason: string;
}
export interface MeasurementRow {
  readonly op: OperationKey;
  readonly label: string;
  readonly title: string;
  readonly shift: number;
  readonly batch?: number;
  readonly value: (record: MicroRecord) => Timing;
}
export interface ScoredRecord {
  readonly e: MicroRecord;
  readonly score: number;
}
export interface ScoreResult {
  readonly usable: readonly MeasurementRow[];
  readonly dropped: readonly MeasurementRow[];
  readonly scored: readonly ScoredRecord[];
  readonly incomplete: readonly {
    readonly e: MicroRecord;
    readonly missing: readonly MeasurementRow[];
  }[];
}
export interface MicroContext {
  readonly measured: readonly MicroRecord[];
  readonly rows: readonly MeasurementRow[];
  readonly views: Readonly<Record<ScoreKey, readonly MeasurementRow[]>>;
  readonly counted: Readonly<Record<ScoreKey, readonly MeasurementRow[]>>;
  readonly best: ReadonlyMap<MeasurementRow, Timing>;
  readonly scores: Readonly<Record<ScoreKey, ScoreResult>>;
  readonly ranks: Readonly<Record<ScoreKey, ReadonlyMap<MicroRecord, number>>>;
}
