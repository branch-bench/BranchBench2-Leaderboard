import { DetailTable } from '../../components/detail-table';
import { Disclosure } from '../../components/disclosure';
import {
  EvidenceDrawer,
  EvidenceHead,
  EvidenceReading,
  EvidenceSource,
  ReadingValue,
} from '../../components/evidence-drawer';
import { MetaGrid } from '../../components/meta';
import { OutcomeStatus } from '../../components/status';
import {
  branchModeLabel,
  fmt,
  plural,
  PROFILE_LABELS,
} from '../../domain/format';
import type { VerbPoint } from '../macrobench/types';
import {
  conditionText,
  samplingText,
  storageScopeText,
  timedUnit,
  timerText,
} from './branch-text';
import { LatencyEvidence } from './evidence';
import { count, latencyParts, latencyText, storageText } from './format';
import {
  branchLatency,
  branchRecordMeasuresStorage,
  branchStorageMedian,
  failedRuns,
  isTimedRep,
  pointKind,
  recordedSettings,
  type Measurement,
  type VerbAxis,
} from './model';
import { isBatchAxis } from './operations';
import { statisticOf, type Statistic } from './stats';

function TimedRuns({
  point,
  storageMeasured,
}: {
  point: VerbPoint;
  storageMeasured: boolean;
}) {
  const timedReps = point.reps?.filter(isTimedRep) ?? [];
  if (!timedReps.length) return null;
  return (
    <Disclosure title={`Timed runs (${timedReps.length})`}>
      <DetailTable
        label="Timed runs"
        className="micro-repetitions"
        head={['Run', 'Status', 'Latency', 'Storage overhead']}
      >
        {timedReps.map((rep, index) => (
          <tr key={index}>
            <th scope="row">{index + 1}</th>
            <td>{rep.status ?? 'Not recorded'}</td>
            <td>{latencyText(rep.latency)}</td>
            <td>{storageText(storageMeasured ? rep.storage_delta : null)}</td>
          </tr>
        ))}
      </DetailTable>
    </Disclosure>
  );
}

/** The evidence of one branch-operation condition: its latency, how it was timed, its runs and the raw record. */
export function BranchEvidencePanel({
  measurement,
  grid,
  statistic,
  onClose,
}: {
  measurement: Measurement;
  /** The branch axes, which name the other conditions of the operation. */
  grid: readonly VerbAxis[];
  statistic: Statistic;
  onClose: () => void;
}) {
  const { record, point, operation } = measurement;
  const summary = branchLatency(point);
  const measuredLatency = latencyParts(statisticOf(summary, statistic));
  const storageMedian = branchStorageMedian(record, point);
  const batch = isBatchAxis(measurement.axis);
  return (
    <EvidenceDrawer titleId="micro-evidence-title" onClose={onClose} micro>
      <EvidenceHead
        titleId="micro-evidence-title"
        title={record.system}
        onClose={onClose}
      >
        {operation}: {conditionText(measurement)}
      </EvidenceHead>
      <EvidenceReading
        summary={
          measuredLatency
            ? samplingText(measurement, statistic)
            : summary.count > 0
              ? `This record keeps no individual latencies, so it has no ${statistic} to show here.`
              : (point.unsupported ?? point.errors?.[0] ?? null)
        }
        note={
          summary.count === 0
            ? 'No timed measurement for this condition.'
            : batch
              ? `Batch wall-clock time: ${count(measurement.value, 'branch', 'branches')} deleted at once, one client per branch.`
              : 'Latency of one call from one client.'
        }
      >
        {measuredLatency ? (
          <ReadingValue {...measuredLatency} />
        ) : summary.count > 0 ? (
          <span className="reading-absent">No {statistic} recorded</span>
        ) : (
          <OutcomeStatus kind={pointKind(point)} />
        )}
      </EvidenceReading>
      <MetaGrid
        className="facts"
        items={[
          ['Condition', conditionText(measurement)],
          ['Recorded settings', recordedSettings(measurement, grid)],
          ['Median latency', latencyText(summary.median)],
          ['Mean latency', latencyText(summary.mean)],
          [batch ? 'Timed batches' : 'Timed runs', summary.count],
          ['Warm-up runs', record.warmup],
          ['Failed runs', failedRuns(point)],
          [
            'Clients',
            batch ? `${fmt(measurement.value)}, one per branch` : '1',
          ],
          ['Median storage overhead', storageText(storageMedian)],
          [
            'Storage scope',
            storageMedian === null
              ? null
              : `${storageScopeText(measurement)} ${count(point.storage?.n ?? 0, 'reading')}.`,
          ],
          [
            'Data size',
            `W = ${record.scale} (${plural(record.scale, 'warehouse')})`,
          ],
          ['Execution mode', branchModeLabel(record.native_only)],
          ['Version', record.version],
        ]}
      />
      {summary.count > 0 && (
        <LatencyEvidence
          summary={summary}
          timer={timerText(measurement)}
          unit={timedUnit(measurement)}
        />
      )}
      <p className="ev-prov">
        Engine {record.engine_commit.slice(0, 7)}. Recorded {record.date}.
      </p>
      <div className="record-details">
        <TimedRuns
          point={point}
          storageMeasured={branchRecordMeasuresStorage(record)}
        />
        <Disclosure title="Run provenance">
          <MetaGrid
            items={[
              ['Run ID', record.run_id],
              ['Engine commit', record.engine_commit],
              ['Source commit', record.commit],
              ['Machine', record.machine],
              [
                'Execution profile',
                PROFILE_LABELS[record.execution_profile] ??
                  record.execution_profile,
              ],
              ['Started', record.started ?? record.date],
            ]}
          />
        </Disclosure>
      </div>
      <EvidenceSource href={record.source}>Raw record JSON</EvidenceSource>
    </EvidenceDrawer>
  );
}
