import type { MacroState } from '../../app/state';
import type { Bootstrap } from '../../data/types';
import { matchesFilters } from '../../domain/filter';
import { hostKey, macroComparisonKey } from '../../domain/host';
import { campaignSlots, groupsOf } from './domain';
import type { MacroGroup, MacroRecord } from './types';

export interface MacroSelection {
  /** Each system's runs on one machine, host and comparison, newest first. */
  readonly slots: ReadonlyMap<string, readonly MacroRecord[]>;
  /** The run each system shows on the host: the newest, unless the reader chose an older one. */
  readonly onHost: readonly MacroRecord[];
  /** The comparison shown: the chosen one when the host has it, otherwise the largest. */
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
    hostKey(campaign, bootstrap.phase),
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
  const onHost = chosen.filter(
    (campaign) => hostKey(campaign, bootstrap.phase) === host,
  );
  const comparisons = groupsOf(
    onHost.map((campaign) => ({
      ...campaign,
      group: macroComparisonKey(campaign),
    })),
  );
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
