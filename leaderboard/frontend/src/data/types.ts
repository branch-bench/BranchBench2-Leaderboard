import type { ReactNode } from 'react';
import type {
  ArchiveRun,
  MacroRecord,
  VerbRecord,
  WorkflowKey,
} from '../features/macrobench/types';
import type {
  DataOpsPoint,
  DataOpsRecord,
} from '../features/microbench/dataops-model';

export type { DataOpsPoint, DataOpsRecord };

export interface Environment {
  readonly cpu?: string;
  readonly cpus?: number;
  readonly memory_bytes?: number;
  readonly [key: string]: unknown;
}
/** The cloud phase of a run. A record made before runs named their phase, and a local run, has none. */
export type RunPhase = 'alpha' | 'prod';
export interface PublishedRecord {
  readonly system: string;
  readonly machine: string;
  readonly folder?: string;
  readonly source: string;
  readonly version: string;
  readonly hosted: 'yes' | 'no';
  readonly tags: readonly string[];
  readonly environment?: Environment;
  readonly execution_profile: string;
  readonly phase?: RunPhase;
  readonly commit?: string;
  readonly date?: string;
  readonly started?: string;
}
export interface ExcludedRecord {
  readonly system?: string;
  readonly machine?: string;
  readonly source?: string;
  readonly reason: string;
  readonly date?: string;
  readonly [key: string]: unknown;
}
export type Phase = 'local' | 'alpha' | 'prod';
export interface Bootstrap {
  readonly phase: Phase;
  readonly macroCampaigns: readonly MacroRecord[];
  readonly macroExcluded: readonly ExcludedRecord[];
  /** Engine summaries used by the local Macrobenchmark heatmap preview. */
  readonly macroArchive: readonly ArchiveRun[];
  readonly verbs: readonly VerbRecord[];
  readonly verbsGrid: readonly {
    readonly verb: string;
    readonly name: string;
    readonly label: string;
    readonly values: readonly number[];
  }[];
  readonly verbsExcluded: readonly ExcludedRecord[];
  /** The point and range data-operation records, an extension lane beside the paper's branch operations. */
  readonly dataOps: readonly DataOpsRecord[];
  readonly dataOpsExcluded: readonly ExcludedRecord[];
  readonly macroSuite: {
    readonly scenarios: Readonly<Record<string, string>>;
  };
}
/** The result whose evidence the dialog shows, and the id of the control that opened it. */
export interface MacroEvidence {
  readonly suite: 'macro';
  readonly campaign: MacroRecord;
  readonly workflow: WorkflowKey;
  readonly opener: string;
}
export interface EvidenceView {
  readonly title: string;
  readonly subtitle: readonly string[];
  readonly source: string;
  readonly body: ReactNode;
}
export type Evidence = MacroEvidence;
