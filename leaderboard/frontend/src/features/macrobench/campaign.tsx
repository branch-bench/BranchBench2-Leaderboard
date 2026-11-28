import { clsx } from 'clsx';
import { useApp } from '../../app/context';
import type { EvidenceView, MacroEvidence } from '../../data/types';
import {
  branchModeLabel,
  gib,
  ordinal,
  PROFILE_LABELS,
  seconds,
} from '../../domain/format';
import { STATUS_LABELS } from '../../domain/status';
import { AttemptBody, Disclosure, Meta } from './attempt';
import {
  completion,
  coverageText,
  groupStats,
  macroEngineCommit,
  outcomeLabel,
  statusKind,
} from './domain';
import { useCatalog, useMacroSelection } from './hooks';

/** The full record of one campaign: the opened workflow first, then the other workflows, other runs and provenance. */
export function CampaignDetails({
  evidence,
  compact = false,
  onSelectCampaign,
}: {
  evidence: MacroEvidence;
  compact?: boolean;
  onSelectCampaign?: (campaign: MacroEvidence['campaign']) => void;
}) {
  const { dispatch, openEvidence } = useApp(),
    { keys, workflow, scenarioName, scenarioId } = useCatalog(),
    { slots, group } = useMacroSelection(),
    { campaign, workflow: selected } = evidence;
  // A run outside the shown comparison, such as an older run, ranks alone.
  const rows = group.rows.includes(campaign) ? group.rows : [campaign];
  const stats = groupStats(rows, selected),
    rank = stats.rank.get(campaign),
    time = completion(campaign, selected),
    attempt = campaign.attempts[selected],
    name = workflow(selected).name;
  const others =
    [...slots.values()].find((slot) => slot.includes(campaign)) ?? [];
  const provenance: readonly (readonly [string, unknown])[] = [
    ['Run ID', campaign.campaign_id],
    ['Comparison group', campaign.group],
    ['Engine commit', macroEngineCommit(campaign)],
    ['Git commit', campaign.commit],
    ['Source SHA-256', campaign.source_sha256],
    ['Dependency lock SHA-256', campaign.lock_sha256],
    ['Python', campaign.python],
    ['Platform', campaign.platform],
    ['CPU', campaign.environment?.cpu ?? 'unknown'],
    ['Logical CPUs', campaign.environment?.cpus ?? 'unknown'],
    ['Memory', gib(campaign.environment?.memory_bytes, 1) ?? 'unknown'],
    ['Started', campaign.started],
    ['Finished', campaign.finished],
    ['Execution mode', branchModeLabel(campaign.native_only)],
    ['Execution profile', PROFILE_LABELS[campaign.execution_profile]],
  ];
  const verdict =
      rank && time !== null
        ? `${ordinal(rank)} of ${stats.timed.length} by ${name}: ${seconds(time)}${stats.timed.length === 1 ? ', the only completed time in this comparison' : time === stats.fastest ? ', the fastest' : stats.fastest !== null && stats.fastest > 0 ? `, ×${(time / stats.fastest).toFixed(2)} the fastest` : ''}.`
        : `Not ranked by ${name}: ${outcomeLabel(attempt)}${attempt.outcome.reasons[0] ? `, ${attempt.outcome.reasons[0]}` : ''}.`,
    selectedDetails = (
      <>
        <p className={rank ? 'verdict' : 'verdict verdict-unranked'}>
          {verdict}
        </p>
        <AttemptBody attempt={attempt} />
      </>
    ),
    runChoices = others.length > 1 && (
      <>
        <p className="section-note">
          Choose which run the leaderboard shows for this system.
        </p>
        <div className="campaign-choices">
          {others.map((other) => (
            <button
              key={other.campaign_id}
              type="button"
              className={clsx(
                'selector',
                other === campaign && 'selector-active',
              )}
              id={`campaign-${other.campaign_id}`}
              aria-pressed={other === campaign}
              onClick={() => {
                dispatch({
                  type: 'run',
                  slot: others.map((item) => item.campaign_id),
                  campaign: other.campaign_id,
                });
                if (onSelectCampaign) onSelectCampaign(other);
                else openEvidence({ ...evidence, campaign: other });
              }}
            >
              {other.started.slice(0, 16).replace('T', ' ')},{' '}
              {coverageText(other, keys)}
            </button>
          ))}
        </div>
      </>
    );
  return (
    <>
      {compact ? (
        <Disclosure title="Attempt details">
          <div className="selected-result compact-result">
            {selectedDetails}
          </div>
        </Disclosure>
      ) : (
        <section className="selected-result">
          <h3>{scenarioName(selected)}</h3>
          <p className="section-note">{workflow(selected).caption}</p>
          {selectedDetails}
        </section>
      )}
      <Disclosure title={`Other scenarios (${keys.length - 1})`}>
        <div className="why-list">
          {keys
            .filter((key) => key !== selected)
            .map((key) => {
              const entry = campaign.attempts[key],
                keyStats = groupStats(rows, key),
                value = completion(campaign, key);
              return (
                <details className="why-item" key={key}>
                  <summary className="why-row">
                    <span className="why-name">
                      <strong>{workflow(key).name}</strong>
                      <span className="row-meta">{scenarioId(key)}</span>
                    </span>
                    <span className="why-value">
                      {value !== null ? (
                        <>
                          <span className="metric-value">{seconds(value)}</span>
                          <span className="row-meta">
                            {keyStats.timed.length >= 2
                              ? `${ordinal(keyStats.rank.get(campaign) ?? 0)} of ${keyStats.timed.length}`
                              : 'the only completed time'}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="rank-status">
                            <span
                              className={`status-chip status-${statusKind(entry)}`}
                            >
                              <span
                                className="outcome-mark outcome-fail"
                                aria-hidden="true"
                              >
                                ✗
                              </span>
                              <span className="status-word">
                                {STATUS_LABELS[statusKind(entry)]}
                              </span>
                            </span>
                          </span>
                          <span className="row-meta">
                            {entry.outcome.reasons[0] ?? ''}
                          </span>
                        </>
                      )}
                    </span>
                  </summary>
                  <AttemptBody attempt={entry} />
                </details>
              );
            })}
        </div>
      </Disclosure>
      {runChoices &&
        (compact ? (
          <Disclosure title={`Other runs on this machine (${others.length})`}>
            {runChoices}
          </Disclosure>
        ) : (
          <>
            <div className="dialog-section">
              <h3>Other runs on this machine</h3>
            </div>
            {runChoices}
          </>
        ))}
      <Disclosure title="Host configuration & provenance">
        <Meta items={provenance} />
      </Disclosure>
      {campaign.tags.length > 0 && (
        <ul className="pill-list">
          {campaign.tags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
      )}
    </>
  );
}

export const macroEvidence = (evidence: MacroEvidence): EvidenceView => ({
  title: evidence.campaign.system,
  subtitle: [
    `v${evidence.campaign.version}`,
    evidence.campaign.machine,
    evidence.campaign.started.slice(0, 10),
  ],
  source: evidence.campaign.source,
  body: <CampaignDetails evidence={evidence} />,
});
