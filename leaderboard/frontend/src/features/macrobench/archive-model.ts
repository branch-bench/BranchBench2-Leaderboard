import type { Bootstrap } from '../../data/types';
import type { ArchiveRow, ArchiveRun, WorkflowKey } from './types';

function mode(run: ArchiveRun) {
  const native = run.evidence.native_only;
  return native === true
    ? 'Native only'
    : native === false
      ? 'Simulation enabled'
      : 'Mode not recorded';
}

const sourceOf = (run: ArchiveRun) => `${run.archive}/${mode(run)}`;

export function archiveOptions(bootstrap: Bootstrap) {
  if (bootstrap.phase !== 'local') return [];
  return [
    ...new Map(bootstrap.macroArchive.map((run) => [sourceOf(run), run])),
  ].map(([value, run]) => ({
    value,
    label: `BB2 archive: ${run.archive} (${mode(run)})`,
    mode: mode(run),
  }));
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
