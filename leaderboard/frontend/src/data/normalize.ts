import type { DataOpsPoint, DataOpsRecord } from './types';

export function normalizeRecords<
  T extends { readonly execution_profile?: string },
>(records: readonly T[]) {
  return records.map((record) => ({
    ...record,
    execution_profile: record.execution_profile ?? 'local_single_host',
  }));
}

/** Normalize a data-operation point so zero-success points carry null latency and throughput. */
export function normalizeDataOpsPoint(point: DataOpsPoint): DataOpsPoint {
  if (point.successful === 0) {
    return {
      ...point,
      latency: null,
      throughput_ops_per_sec: null,
      samples_sec: [],
    };
  }
  return point;
}

export function normalizeDataOpsRecords(
  records: readonly (Omit<DataOpsRecord, 'execution_profile'> & {
    readonly execution_profile?: string;
  })[],
): readonly DataOpsRecord[] {
  return normalizeRecords(records).map((record) => ({
    ...record,
    points: record.points.map(normalizeDataOpsPoint),
  }));
}
