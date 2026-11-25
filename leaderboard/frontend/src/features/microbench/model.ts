import type { Bootstrap } from '../../data/types';
import type { VerbPoint, VerbRecord } from '../macrobench/types';
import { isBranchOperation, type BranchOperation } from './operations';

export type VerbAxis = Bootstrap['verbsGrid'][number];

export interface Measurement {
  readonly record: VerbRecord;
  readonly point: VerbPoint;
  readonly operation: BranchOperation;
  readonly axis: VerbAxis;
  readonly value: number;
}

const POINT_ID = /^([a-z_]+):([a-z_]+)=(-?(?:\d+(?:\.\d+)?|\.\d+))$/;

export const configurationKey = (record: VerbRecord) =>
  [
    record.system,
    record.machine,
    record.version,
    record.execution_profile,
    record.engine_commit,
    record.commit,
  ].join('\u0000');

export const cellKey = (measurement: Measurement) =>
  `${configurationKey(measurement.record)}\u0000${measurement.axis.name}\u0000${measurement.value}`;

export const sourceKey = (measurement: Measurement) =>
  `${measurement.record.source}\u0000${measurement.point.id}`;

const newer = (left: Measurement, right: Measurement) =>
  (left.record.started ?? left.record.date ?? left.record.run_id).localeCompare(
    right.record.started ?? right.record.date ?? right.record.run_id,
  );

/** Engine points for one paper operation. Only the paper's 10-run records are eligible. */
export function measurementsFor(
  records: readonly VerbRecord[],
  grid: readonly VerbAxis[],
  operation: BranchOperation,
  nativeOnly: boolean,
): readonly Measurement[] {
  const axes = new Map(
    grid
      .filter((axis) => axis.verb === operation && isBranchOperation(axis.verb))
      .map((axis) => [axis.name, axis]),
  );
  const latest = new Map<string, Measurement>();
  for (const record of records) {
    if (record.reps !== 10 || record.native_only !== nativeOnly) continue;
    for (const point of record.points) {
      const match = POINT_ID.exec(point.id);
      if (!match || match[1] !== operation) continue;
      if (point.verb && point.verb !== operation) continue;
      const axis = axes.get(match[2]);
      const value = Number(match[3]);
      if (!axis || !Number.isFinite(value) || !axis.values.includes(value))
        continue;
      const measurement = { record, point, operation, axis, value };
      const key = cellKey(measurement);
      const previous = latest.get(key);
      if (!previous || newer(previous, measurement) <= 0)
        latest.set(key, measurement);
    }
  }
  return [...latest.values()];
}

export interface SystemColumn {
  readonly key: string;
  readonly record: VerbRecord;
}

export function columnsFor(
  measurements: readonly Measurement[],
): readonly SystemColumn[] {
  const columns = new Map<string, VerbRecord>();
  for (const measurement of measurements)
    columns.set(configurationKey(measurement.record), measurement.record);
  return [...columns.entries()]
    .map(([key, record]) => ({ key, record }))
    .sort(
      (left, right) =>
        left.record.system.localeCompare(right.record.system) ||
        left.record.machine.localeCompare(right.record.machine),
    );
}
