import type { AppState } from '../../app/state';
import type { Bootstrap } from '../../data/types';
import { hostKey, macroComparisonKey } from '../../domain/host';
import { KNOWN_WORKFLOW_KEYS } from '../../domain/workflows';
import { matchesFilters } from '../../domain/filter';
import { campaignSlots, groupsOf } from './domain';
import type { MacroGroup } from './types';
import { SCENARIOS } from './domain';

export const getWorkflowKeys = (
  bootstrap: Pick<Bootstrap, 'macroSuite'>,
): readonly string[] =>
  Object.keys(bootstrap.macroSuite.scenarios).length
    ? Object.keys(bootstrap.macroSuite.scenarios)
    : KNOWN_WORKFLOW_KEYS;
export const scenarioName = (
  key: string,
  bootstrap: Pick<Bootstrap, 'macroSuite'>,
) =>
  Object.hasOwn(SCENARIOS, key)
    ? SCENARIOS[key]
    : (bootstrap.macroSuite.scenarios[key] ?? key);

export const selectedWorkflowKey = (
  keys: readonly string[],
  column: string | undefined,
  rank: string,
) => {
  const workflow = column?.replace(/^setup-/, '');
  return workflow && keys.includes(workflow)
    ? workflow
    : (keys.find((key) => key === rank) ?? keys[0] ?? 'rl_env');
};

export function getMacroSelection(bootstrap: Bootstrap, state: AppState) {
  const slots = campaignSlots(bootstrap.macroCampaigns, (campaign) =>
    hostKey(campaign, bootstrap.phase),
  );
  const chosen = [...slots.values()].flatMap((slot) => {
    const latest = slot[0];
    return latest
      ? [
          slot.find((campaign) => state.campaign.has(campaign.campaign_id)) ??
            latest,
        ]
      : [];
  });
  const onHost = chosen.filter(
    (campaign) => hostKey(campaign, bootstrap.phase) === state.host,
  );
  const comparisons = groupsOf(
    onHost.map((campaign) => ({
      ...campaign,
      group: macroComparisonKey(campaign),
    })),
  );
  const comparison = comparisons.some(
    (group) => group.group === state.comparison,
  )
    ? state.comparison
    : (comparisons[0]?.group ?? '');
  const selected = onHost.filter(
    (campaign) => macroComparisonKey(campaign) === comparison,
  );
  const filtered = selected.filter((campaign) =>
    matchesFilters(campaign, {
      hosted: state.macroHosted,
      systems: state.macroSystem,
      machines: state.macroMachine,
      tags: state.macroTag,
    }),
  );
  const group: MacroGroup = {
    group: selected[0]?.group ?? '',
    rows: filtered,
    nativeOnly: Boolean(selected[0]?.native_only),
  };
  const knownIds = new Set(
    bootstrap.macroCampaigns.map((campaign) => campaign.campaign_id),
  );
  const campaigns = new Set(
    [...state.campaign].filter((id) => knownIds.has(id)),
  );
  return { slots, comparisons, comparison, selected, onHost, group, campaigns };
}

export const getMacroGroups = (
  bootstrap: Bootstrap,
  state: AppState,
): readonly MacroGroup[] => {
  const { group } = getMacroSelection(bootstrap, state);
  return group.rows.length ? [group] : [];
};
