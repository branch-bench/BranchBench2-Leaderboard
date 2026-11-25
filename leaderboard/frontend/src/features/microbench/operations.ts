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

export const DESCRIPTION: Readonly<Record<BranchOperation, string>> = {
  branch:
    'Create a branch from a branch head or a commit. The operation completes when the new branch can serve a query.',
  commit: 'Record the head of a branch as a commit.',
  reset: 'Set the head of a branch to a commit in its history.',
  diff: 'Compare two states and report their schema and data differences.',
  merge:
    'Reconcile the source and target states against their common ancestor.',
  rebase: 'Apply a branch’s changes to the head of another branch.',
  revert:
    'Undo the changes introduced by a commit. Record the result as a new commit.',
  delete:
    'Remove a branch or commit reference. Storage reclamation is measured separately.',
};
