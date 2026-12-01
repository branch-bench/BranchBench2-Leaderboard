import { groups } from 'd3-array';
import type { PublishedRecord } from '../../data/types';
import { hostKey, isUnrecordedHost, phaseRank } from '../../domain/host';
import type { VerbRecord } from '../macrobench/types';
import {
  dataLatency,
  dataOpsHeatGroupKey,
  pointOf,
  type DataOpsRecord,
} from './dataops-model';
import { branchLatency, branchProtocolKey, failedRuns } from './model';
import { statisticOf, type LatencySummary, type Statistic } from './stats';

type Run = VerbRecord | DataOpsRecord;
type Reading =
  | { readonly seconds: number; readonly calls: number; readonly record: Run }
  | { readonly reason: string; readonly record?: Run };

export interface SummaryRow {
  readonly record: Run;
  readonly branch: Reading;
  readonly query: Reading;
  readonly speed: { readonly branch: number; readonly query: number } | null;
}

export interface SummaryGroup {
  readonly key: string;
  readonly rows: readonly SummaryRow[];
  readonly branchRun?: VerbRecord;
  readonly queryRun?: DataOpsRecord;
  readonly matchedSystems: number;
  readonly missingSetting: string | null;
}

const branchPoint = (record: VerbRecord) =>
  record.scale === 1
    ? record.points.find((p) => p.id === 'branch:live=1')
    : undefined;
const readPoint = (record: DataOpsRecord) => pointOf(record, 'point_read', 1);

function timing(
  record: Run,
  measurement: LatencySummary,
  statistic: Statistic,
): Reading {
  const value = statisticOf(measurement, statistic);
  if (value === null) {
    return {
      record,
      reason:
        measurement.count > 0
          ? `No ${statistic} recorded`
          : 'No positive timed measurement',
    };
  }
  if (value <= 0 || measurement.count < 1)
    return { record, reason: 'No positive timed measurement' };
  return { record, seconds: value, calls: measurement.count };
}

function branchReading(
  record: VerbRecord | undefined,
  statistic: Statistic,
): Reading {
  const point = record && branchPoint(record);
  if (!record || !point) return { reason: 'Not measured at this setting' };
  if (point.status === 'unsupported')
    return { record, reason: 'Not supported' };
  if (point.status === 'timed_out') return { record, reason: 'Timed out' };
  if (point.status !== 'ok' || failedRuns(point) > 0)
    return { record, reason: 'Failed' };
  return timing(record, branchLatency(point), statistic);
}

function queryReading(
  record: DataOpsRecord | undefined,
  statistic: Statistic,
): Reading {
  const point = record && readPoint(record);
  if (!record || !point) return { reason: 'Not measured at this setting' };
  if (point.failed > 0) return { record, reason: 'Failed calls' };
  return timing(record, dataLatency(point), statistic);
}

const byVersion = (record: PublishedRecord) =>
  JSON.stringify([record.system, record.version]);

/** A partial rerun of another operation does not replace an earlier attempt at this one. */
function latest<T extends Run>(
  records: readonly T[],
  point: (record: T) => unknown,
) {
  return new Map(
    [...records]
      .sort(
        (a, b) =>
          Number(Boolean(point(a))) - Number(Boolean(point(b))) ||
          (a.started ?? a.date).localeCompare(b.started ?? b.date) ||
          a.source.localeCompare(b.source),
      )
      .map((record) => [byVersion(record), record]),
  );
}

function compare(
  branches: VerbRecord[],
  queries: DataOpsRecord[],
  key: string,
  statistic: Statistic,
): SummaryGroup {
  const branchRuns = latest(branches, branchPoint);
  const queryRuns = latest(queries, readPoint);
  const rows = [...new Set([...branchRuns.keys(), ...queryRuns.keys()])]
    .map((id) => ({
      record: branchRuns.get(id) ?? queryRuns.get(id)!,
      branch: branchReading(branchRuns.get(id), statistic),
      query: queryReading(queryRuns.get(id), statistic),
    }))
    .sort(
      (a, b) =>
        a.record.system.localeCompare(b.record.system) ||
        a.record.version.localeCompare(b.record.version, undefined, {
          numeric: true,
        }),
    );
  const complete = rows.flatMap((row) =>
    'seconds' in row.branch && 'seconds' in row.query
      ? [
          {
            system: row.record.system,
            branch: row.branch.seconds,
            query: row.query.seconds,
          },
        ]
      : [],
  );
  const fastestBranch = Math.min(...complete.map((row) => row.branch));
  const fastestQuery = Math.min(...complete.map((row) => row.query));
  const record = rows[0].record;
  const missingSetting = isUnrecordedHost(hostKey(record))
    ? 'The server hardware was not recorded, so these times cannot be compared.'
    : !record.phase && record.execution_profile !== 'local_single_host'
      ? 'These cloud runs do not share a recorded benchmark configuration, so their times cannot be compared.'
      : null;
  const matchedSystems = missingSetting
    ? 0
    : new Set(complete.map((row) => row.system)).size;
  return {
    key,
    branchRun: branches[0],
    queryRun: queries[0],
    matchedSystems,
    missingSetting,
    rows: rows.map((row) => ({
      ...row,
      speed:
        matchedSystems >= 2 && 'seconds' in row.branch && 'seconds' in row.query
          ? {
              branch: fastestBranch / row.branch.seconds,
              query: fastestQuery / row.query.seconds,
            }
          : null,
    })),
  };
}

/** Keep a one-sided group so a missing axis never looks like a zero or a missing database. */
function protocols<T>(
  records: T[],
  key: (record: T) => string,
): [string, T[]][] {
  return records.length ? groups(records, key) : [['', []]];
}

export function summaryGroups(
  verbs: readonly VerbRecord[],
  dataOps: readonly DataOpsRecord[],
  statistic: Statistic = 'median',
) {
  const runs: Run[] = [...verbs, ...dataOps];
  const batches = groups(runs, (record) =>
    JSON.stringify([
      hostKey(record),
      record.machine,
      record.phase,
      record.engine_commit,
    ]),
  );
  const comparisons = batches.flatMap(([batch, records]) => {
    const branch = protocols<VerbRecord>(
      records.filter((r) => 'scale' in r),
      branchProtocolKey,
    );
    const query = protocols(
      records.filter((r) => 'workload' in r),
      (r) =>
        JSON.stringify([
          r.workload.dataset,
          r.workload.table,
          dataOpsHeatGroupKey(r, 'point_read'),
        ]),
    );
    return branch.flatMap(([branchKey, branchRuns]) =>
      query.map(([queryKey, queryRuns]) =>
        compare(
          branchRuns,
          queryRuns,
          JSON.stringify([batch, branchKey, queryKey]),
          statistic,
        ),
      ),
    );
  });
  return comparisons.sort(
    (a, b) =>
      b.matchedSystems - a.matchedSystems ||
      phaseRank(a.rows[0].record) - phaseRank(b.rows[0].record) ||
      a.key.localeCompare(b.key),
  );
}
