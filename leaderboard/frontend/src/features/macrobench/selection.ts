import type { MacroState } from '../../app/state';
import type { Bootstrap } from '../../data/types';
import { matchesFilters } from '../../domain/filter';
import { branchModeLabel, presetLabel, systemLabel } from '../../domain/format';
import { hostKey, macroComparisonKey, phaseRank } from '../../domain/host';
import { campaignSlots, groupsOf } from './domain';
import type { MacroGroup, MacroRecord } from './types';

export interface MacroSelection {
  /** Each system's runs on one machine, host and comparison, newest first. */
  readonly slots: ReadonlyMap<string, readonly MacroRecord[]>;
  /** The run each system shows on the host: the newest, unless the reader chose an older one. */
  readonly onHost: readonly MacroRecord[];
  /**
   * Every comparison on the host, the default first: a Prod comparison before an Alpha one, both before runs
   * without a phase, Simulation enabled before Native only, and the largest first within each.
   */
  readonly comparisons: readonly MacroGroup[];
  /** The comparison shown: the chosen one when the host has it, otherwise the default. */
  readonly comparison: string;
  readonly defaultComparison: string;
  /** The runs of the shown comparison, before filters. */
  readonly selected: readonly MacroRecord[];
  /** The runs of the shown comparison after filters. */
  readonly group: MacroGroup;
}

/** The Macrobench comparison on one host. Search narrows the rows later, so it never changes ranks or shading. */
export function macroSelection(
  bootstrap: Bootstrap,
  host: string,
  macro: Pick<MacroState, 'campaign' | 'comparison' | 'filters'>,
): MacroSelection {
  const slots = campaignSlots(bootstrap.macroCampaigns, (campaign) =>
    hostKey(campaign),
  );
  const chosen = [...slots.values()].flatMap((slot) => {
    const latest = slot[0];
    return latest
      ? [
          slot.find((campaign) => macro.campaign.has(campaign.campaign_id)) ??
            latest,
        ]
      : [];
  });
  const onHost = chosen.filter((campaign) => hostKey(campaign) === host);
  const groupRank = (group: MacroGroup) =>
    Math.min(...group.rows.map(phaseRank));
  const modeRank = (group: MacroGroup) =>
    group.rows.every((row) => row.native_only) ? 1 : 0;
  const comparisons = [
    ...groupsOf(
      onHost.map((campaign) => ({
        ...campaign,
        group: macroComparisonKey(campaign),
      })),
    ),
  ].sort((a, b) => groupRank(a) - groupRank(b) || modeRank(a) - modeRank(b));
  const defaultComparison = comparisons[0]?.group ?? '';
  const comparison = comparisons.some(
    (group) => group.group === macro.comparison,
  )
    ? macro.comparison
    : defaultComparison;
  const selected = onHost.filter(
    (campaign) => macroComparisonKey(campaign) === comparison,
  );
  return {
    slots,
    onHost,
    comparisons,
    comparison,
    defaultComparison,
    selected,
    group: {
      group: selected[0]?.group ?? '',
      rows: selected.filter((campaign) =>
        matchesFilters(campaign, macro.filters),
      ),
      nativeOnly: Boolean(selected[0]?.native_only),
    },
  };
}

/** Match the recorded workload, not a system name or the order of comparisons in the menu. */
function modeWorkload(row: MacroRecord): string {
  const attempts = Object.fromEntries(
    Object.entries(row.attempts).map(([scenario, attempt]) => [
      scenario,
      attempt.effective ?? attempt.config_sha256 ?? row.group,
    ]),
  );
  // Older comparisons also identify a source revision, dependency lock and runtime.
  const legacy = row.phase
    ? null
    : [
        row.source_sha256 ?? row.commit,
        row.lock_sha256,
        row.engine_commit ?? row.engine?.commit,
        row.python,
        row.platform,
      ];
  return JSON.stringify(
    [
      row.phase,
      row.preset,
      row.machine,
      row.execution_profile,
      attempts,
      legacy,
    ],
    (_key, value: unknown) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
          )
        : value,
  );
}

export function otherModeComparison(
  selection: MacroSelection,
): string | undefined {
  const row = selection.selected[0];
  if (!row) return undefined;
  const workload = modeWorkload(row);
  const peer = selection.onHost.find(
    (other) =>
      other.native_only !== row.native_only && modeWorkload(other) === workload,
  );
  return peer && macroComparisonKey(peer);
}

/**
 * What tells comparisons on one host apart without exposing CI phase tokens:
 * workload and mode first, adding participating systems and latest run date when peers share that title.
 */
export function comparisonLabel(
  group: MacroGroup,
  peers: readonly MacroGroup[],
): string {
  const first = group.rows[0];
  if (!first) return '';
  const base = `${presetLabel(first.preset)} · ${branchModeLabel(first.native_only)}`;
  const sameTitlePeers = peers.filter((peer) => {
    const row = peer.rows[0];
    return (
      row !== undefined &&
      row.preset === first.preset &&
      Boolean(row.native_only) === Boolean(first.native_only)
    );
  });
  if (sameTitlePeers.length <= 1) return base;
  const names = [
    ...new Set(group.rows.map((row) => systemLabel(row, group.rows))),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const systems =
    names.length > 3
      ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
      : names.join(', ');
  const latest = group.rows
    .map((row) => row.started.slice(0, 10))
    .sort()
    .at(-1);
  return `${base} · ${systems} · ${latest}`;
}
