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
    'Creates a branch from a state. It completes when the branch can serve a data query.',
  commit:
    'Records the head of a branch as a commit. It completes when the commit can be passed to branch, reset, or diff.',
  reset:
    'Sets the head of a branch to a commit in its history. It completes when reads on the branch observe that commit.',
  diff: 'Compares two states and returns their schema and data differences.',
  merge:
    'Performs a three-way merge of a source state into a target branch. It completes when reads observe the merged state.',
  rebase:
    'Moves a branch onto the head of another branch. It completes when reads observe the rebased state.',
  revert:
    'Undoes the changes that a commit introduced relative to its parent and records the result as a new commit.',
  delete:
    'Removes a branch or commit reference. It completes when the reference is removed; storage reclamation is measured separately.',
};
