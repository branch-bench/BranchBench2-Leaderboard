import { useMemo } from 'react';
import { useApp } from '../../app/context';
import {
  scenarioId,
  scenarioName,
  workflow,
  workflowKeys,
  type WorkflowDefinition,
} from './definitions';
import { macroSelection } from './selection';
import type { WorkflowKey } from './types';

export interface WorkflowCatalog {
  readonly keys: readonly WorkflowKey[];
  readonly workflow: (key: WorkflowKey) => WorkflowDefinition;
  readonly scenarioName: (key: WorkflowKey) => string;
  readonly scenarioId: (key: WorkflowKey) => string;
}

/** The published suite's workflows, each with its definition and scenario title. */
export function useCatalog(): WorkflowCatalog {
  const { scenarios } = useApp().bootstrap.macroSuite;
  return useMemo(
    () => ({
      keys: workflowKeys(scenarios),
      workflow: (key) => workflow(key, scenarios),
      scenarioName: (key) => scenarioName(key, scenarios),
      scenarioId: (key) => scenarioId(key, scenarios),
    }),
    [scenarios],
  );
}

/** The Macrobench comparison on the selected host. */
export function useMacroSelection() {
  const { bootstrap, state } = useApp();
  return useMemo(
    () => macroSelection(bootstrap, state.host, state.macro),
    [bootstrap, state.host, state.macro],
  );
}
