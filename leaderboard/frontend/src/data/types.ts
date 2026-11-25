import type { ReactNode } from 'react';
import type {
  MacroRecord,
  VerbRecord,
  WorkflowKey,
} from '../features/macrobench/types';

export interface Environment {
  readonly cpu?: string;
  readonly cpus?: number;
  readonly memory_bytes?: number;
  readonly [key: string]: unknown;
}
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
  readonly region?: string;
  readonly commit?: string;
  readonly date?: string;
  readonly started?: string;
  readonly demo?: boolean;
  readonly note?: string;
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
  readonly branchRuns: readonly (PublishedRecord & {
    readonly sql: readonly {
      statement: string;
      batch: number;
      tries: readonly (number | null)[];
    }[];
    readonly times: readonly (number | null)[];
    readonly suite: string;
  })[];
  readonly verbs: readonly VerbRecord[];
  readonly verbsExcluded: readonly ExcludedRecord[];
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
export type Evidence =
  | MacroEvidence
  | {
      suite: 'micro';
      opener: string;
      record: PublishedRecord;
      view: EvidenceView;
    };
