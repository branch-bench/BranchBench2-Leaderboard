/** The word for every state a result or a check can show. Unsupported is an incomplete attempt that reports an unsupported operation, as in the paper. */
export const STATUS_LABELS = {
  verified: 'Correct',
  incomplete: 'Incomplete',
  unsupported: 'Unsupported',
  failed: 'Failed',
  timed_out: 'Timed out',
  not_applicable: 'Not applicable',
} as const;
export type StatusKind = keyof typeof STATUS_LABELS;
