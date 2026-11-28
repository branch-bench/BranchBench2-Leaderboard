/**
 * The word for every state a result or a check can show. Macrobenchmark cells follow Paper Table 5 and
 * map strictly to Correct (verified) or the three unsuccessful states: Failed, Unsupported, and Timed out.
 */
export const STATUS_LABELS = {
  verified: 'Correct',
  incomplete: 'Incomplete',
  unsupported: 'Unsupported',
  unranked: 'Unranked',
  failed: 'Failed',
  timed_out: 'Timed out',
  not_applicable: 'Not applicable',
} as const;
export type StatusKind = keyof typeof STATUS_LABELS;
export type MacroStatusKind =
  'verified' | 'failed' | 'unsupported' | 'timed_out';
