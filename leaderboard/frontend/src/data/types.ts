import type { ReactNode } from 'react';
import type { MicroRecord, Suite } from '../features/microbench/types';
import type { MacroRecord, VerbRecord } from '../features/macrobench/types';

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
}
export interface ExcludedRecord {
  readonly system?: string;
  readonly machine?: string;
  readonly source?: string;
  readonly reason: string;
  readonly date?: string;
  readonly [key: string]: unknown;
}
export interface SystemDefinition {
  readonly system: string;
  readonly hosted: 'yes' | 'no';
  readonly tags: readonly string[];
  readonly requirements: string;
  readonly credentials: readonly string[];
}
export interface Bootstrap {
  readonly phase: 'local' | 'alpha' | 'prod';
  readonly suite: Suite;
  readonly data: readonly MicroRecord[];
  readonly excluded: readonly ExcludedRecord[];
  readonly systems: Readonly<Record<string, SystemDefinition>>;
  readonly macroCampaigns: readonly MacroRecord[];
  readonly macroExcluded: readonly ExcludedRecord[];
  readonly verbs: readonly VerbRecord[];
  readonly verbsExcluded: readonly ExcludedRecord[];
  readonly macroSuite: {
    readonly scenarios: Readonly<Record<string, string>>;
    readonly outcomes: readonly string[];
    readonly verbs: readonly string[];
    readonly suite: string;
  };
}
export interface DetailSelection {
  readonly kind: 'micro' | 'macro';
  readonly title: string;
  readonly subtitle?: readonly string[];
  readonly source?: string;
  readonly content: ReactNode;
  readonly opener: HTMLElement | SVGElement;
}
