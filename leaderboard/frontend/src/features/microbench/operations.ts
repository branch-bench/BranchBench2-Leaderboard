/** BranchBench2 §2.2. Conditions vary the experiment, not the operation. */
export const BRANCH_OPERATIONS = [
  'branch',
  'commit',
  'reset',
  'diff',
  'merge',
  'rebase',
  'revert',
  'delete',
] as const;
export type BranchOperation = (typeof BRANCH_OPERATIONS)[number];
export const isBranchOperation = (value?: string): value is BranchOperation =>
  BRANCH_OPERATIONS.some((operation) => operation === value);

/**
 * Condition axes that are not one of the paper's 20 single-client operation–condition pairs (§5.3). The engine
 * declares 22 axes. This reading of the paper is a working interpretation: Appendix D is not available here.
 */
export const AXIS_NOTES: Readonly<Record<string, string>> = {
  'delete:parallel':
    'Figure 4. Each timed run deletes this many branches at once, one client per branch. The time is the whole batch’s wall-clock time, not one call’s latency.',
  'delete:live':
    'Additional engine axis. It is not among the paper’s 20 operation–condition pairs.',
};
export const axisNote = (axis: { verb: string; name: string }) =>
  AXIS_NOTES[`${axis.verb}:${axis.name}`];
/** Whether an axis times a concurrent batch instead of one call from one client. */
export const isBatchAxis = (axis: { verb: string; name: string }) =>
  axis.verb === 'delete' && axis.name === 'parallel';
