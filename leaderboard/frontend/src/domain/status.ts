/**
 * The word for every state a result or a check can show. Unsupported is an incomplete attempt that reports an
 * unsupported operation, as in the paper. Unranked is an attempt that met the paper's correctness criteria and that
 * the leaderboard's stricter verification rejected.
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
