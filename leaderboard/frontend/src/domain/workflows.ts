export const KNOWN_WORKFLOW_KEYS = [
  'rl_env',
  'context_mgmt',
  'multi_agent',
  'dev_agent',
  'ops_agent',
  'data_agent',
] as const;
export type KnownWorkflowKey = (typeof KNOWN_WORKFLOW_KEYS)[number];
