import type { Bootstrap } from '../../data/types';
import { branchModeLabel } from '../../domain/format';
import type { ArchiveRow, ArchiveRun, WorkflowKey } from './types';

const sourceOf = (run: ArchiveRun) =>
  `${run.archive}/${run.evidence.native_only === true ? 'native' : run.evidence.native_only === false ? 'simulated' : 'unknown'}`;

export function archiveOptions(bootstrap: Bootstrap) {
  if (bootstrap.phase !== 'local') return [];
  return [
    ...new Map(bootstrap.macroArchive.map((run) => [sourceOf(run), run])),
  ].map(([value, run]) => {
    const mode = branchModeLabel(run.evidence.native_only);
    return {
      value,
      archive: run.archive,
      label: `BB2 archive: ${run.archive} (${mode})`,
      mode,
      nativeOnly:
        run.evidence.native_only === true
          ? true
          : run.evidence.native_only === false
            ? false
            : null,
      simulated: run.evidence.native_only === false,
    };
  });
}

export const archiveRowId = (run: ArchiveRun) =>
  `archive-${encodeURIComponent(`${sourceOf(run)}/${run.backend}`)}`;

/** Systems from one archive and mode. Each cell uses a single recorded run. */
export function archiveRows(
  runs: readonly ArchiveRun[],
  source: string,
): readonly ArchiveRow[] {
  const rows = new Map<
    string,
    { id: string; system: string; runs: Map<WorkflowKey, ArchiveRun> }
  >();
  for (const run of runs) {
    if (sourceOf(run) !== source) continue;
    const id = archiveRowId(run);
    let row = rows.get(id);
    if (!row) {
      row = { id, system: run.system, runs: new Map() };
      rows.set(id, row);
    }
    row.runs.set(run.scenario, run);
  }
  return [...rows.values()];
}
