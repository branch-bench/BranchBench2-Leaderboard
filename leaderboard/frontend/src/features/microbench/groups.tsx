import type { MicroState } from '../../app/state';
import type { Bootstrap } from '../../data/types';
import { matchesFilters } from '../../domain/filter';
import { PROFILE_LABELS, uniq } from '../../domain/format';
import { hostKey } from '../../domain/host';
import { metadataColumns, scoreColumnId } from './columns';
import { microContext, missingText, SCORE_NAMES, scoreName } from './domain';
import type { MatrixColumn } from './matrix';
import { SCORE_KEYS, type MicroContext, type MicroRecord } from './types';

export interface MicroGroup {
  readonly title: string;
  readonly ctx: MicroContext;
  /** Whether the host shows several execution profiles, so each group names its own. */
  readonly named: boolean;
  readonly suffix: string;
}

/** The Microbench records on the host after filters, compared within one group per execution profile. */
export function microGroups(
  bootstrap: Bootstrap,
  host: string,
  micro: MicroState,
): MicroGroup[] {
  const shown = bootstrap.data.filter(
    (record) =>
      hostKey(record, bootstrap.phase) === host &&
      matchesFilters(record, micro.filters),
  );
  const profiles = uniq(shown.map((record) => record.execution_profile));
  return profiles.map((profile) => ({
    title:
      profiles.length > 1 ? (PROFILE_LABELS[profile] ?? profile) : 'Operations',
    ctx: microContext(
      bootstrap.suite,
      micro.mode,
      micro.ticked,
      shown.filter((record) => record.execution_profile === profile),
    ),
    named: profiles.length > 1,
    suffix: profile === 'local_single_host' ? 'no' : `no-${profile}`,
  }));
}

/** One group's matrix columns: its three scores, every measurement, then configuration. */
export function microColumns(ctx: MicroContext): MatrixColumn<MicroRecord>[] {
  return [
    ...SCORE_KEYS.map((key): MatrixColumn<MicroRecord> => ({
      id: scoreColumnId(key),
      label: scoreName(key, ctx),
      group: 'Relative scores, lower is better',
      numeric: true,
      default: true,
      score: key,
      value: (record) =>
        ctx.scores[key].scored.find((hit) => hit.record === record)?.score ??
        null,
      title: 'Relative score. Hiding a column does not change this score.',
      render: (record) => {
        const result = ctx.scores[key],
          hit = result.scored.find((item) => item.record === record);
        if (!hit)
          return (
            <span
              className="cell-absent"
              title={`No ${SCORE_NAMES[key]} score: ${missingText(result, record)}`}
            >
              No score
            </span>
          );
        const composite = result.usable.length !== 1;
        return (
          <span
            className="score-value"
            title={`Unrounded ${SCORE_NAMES[key]} score: ${hit.score}${composite ? ', composite of several workloads, no single elapsed time' : ''}`}
          >
            ×{hit.score.toFixed(2)}
          </span>
        );
      },
    })),
    ...ctx.rows.map((row): MatrixColumn<MicroRecord> => ({
      id: row.op,
      label: row.label,
      title: row.title,
      group: ctx.views.branch.includes(row)
        ? 'Branching, seconds'
        : ctx.views.data.includes(row)
          ? 'Reads & writes, seconds'
          : 'Setup, seconds',
      numeric: true,
      timing: true,
      default: true,
      value: row.value,
    })),
    ...metadataColumns<MicroRecord>(),
  ];
}
