export interface SystemInfo {
  readonly system: string;
  readonly hosted: 'yes' | 'no';
  readonly tags: readonly string[];
  readonly requirements: string;
  readonly credentials: readonly string[];
}

export interface WizardSuite {
  readonly tries: number;
  readonly table: string;
  readonly rows: readonly { readonly op: string }[];
  readonly dataset: { readonly row_counts: Readonly<Record<string, number>> };
}

export interface WizardData {
  readonly systems: Readonly<Record<string, SystemInfo>>;
  readonly suite: WizardSuite;
}

export type ScriptResult =
  | { readonly ok: true; readonly script: string }
  | { readonly ok: false; readonly error: string };
export type Preset = 'mini' | 'full';

export interface RunConfig {
  readonly systems: readonly string[];
  readonly machine: string;
  readonly location: string;
  readonly suite?: 'macro';
  readonly preset?: Preset;
}

export interface PreparedRun extends RunConfig {
  readonly script: string;
}

export const SCENARIOS = [
  'rl_env',
  'context_mgmt',
  'multi_agent',
  'dev_agent',
  'ops_agent',
  'data_agent',
] as const;
export const shellQuote = (value: string): string =>
  "'" + value.replaceAll("'", "'\\''") + "'";
export const systemDisplaySlug = (system: SystemInfo): string =>
  system.system.toLowerCase().replace(/\s+/g, '-');

export function systemChoices(
  catalog: WizardData['systems'],
): readonly (readonly [string, SystemInfo])[] {
  return Object.entries(catalog).sort(
    ([, a], [, b]) =>
      Number(a.hosted === 'yes') - Number(b.hosted === 'yes') ||
      a.system.localeCompare(b.system),
  );
}

export function commandsFor(
  catalog: WizardData['systems'],
  systems: readonly string[],
  machine: string,
  location: string,
  macro: { readonly preset: string } | null = null,
): ScriptResult {
  if (
    !systems.length ||
    systems.some((system) => !Object.hasOwn(catalog, system))
  )
    return { ok: false, error: 'Choose at least one supported database.' };
  if (!machine)
    return { ok: false, error: 'Enter a machine name to preview the script.' };
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(machine))
    return { ok: false, error: 'Use a valid machine name.' };
  const hosted = systems.some((system) => catalog[system]?.hosted === 'yes');
  if (macro) {
    if (hosted)
      return { ok: false, error: 'Macrobench runs only on local databases.' };
    if (!['mini', 'full'].includes(macro.preset))
      return { ok: false, error: 'Choose the Quick or Full workload.' };
    const runs = systems.map(
      (system) =>
        `python -m leaderboard.run_macro ${system} --preset ${macro.preset} --machine ${shellQuote(machine)} || keep $?`,
    );
    return {
      ok: true,
      script: [
        'status=0',
        'keep() { [ "$status" -ne 0 ] || status=$1; }',
        ...runs,
        'python -m leaderboard.site --phase local || keep $?',
        'exit "$status"',
      ].join('\n'),
    };
  }
  if (
    hosted &&
    (!location.trim() ||
      location.length > 120 ||
      [...location].some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ))
  )
    return {
      ok: false,
      error: 'Enter a valid client location for managed databases.',
    };
  const commands = systems.map(
    (system) =>
      `python -m leaderboard.run ${system} --machine ${shellQuote(machine)}${catalog[system]?.hosted === 'yes' ? ` --client-location ${shellQuote(location.trim())}` : ''}`,
  );
  return {
    ok: true,
    script: [...commands, 'python -m leaderboard.site --phase local'].join(
      ' &&\n',
    ),
  };
}

export function submissionScaffold(
  name: string,
  slug: string,
  hosted: boolean,
): ScriptResult {
  const cleanName = name.trim() || 'MyForkDB';
  const cleanSlug = slug.trim();
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(cleanSlug))
    return {
      ok: false,
      error:
        'Use a valid folder/adapter ID that starts with a lowercase letter.',
    };
  const sysJson = JSON.stringify(
    {
      system: cleanName,
      proprietary: 'no',
      hosted: hosted ? 'yes' : 'no',
      tuned: 'no',
      tags: ['SQL', 'copy-on-write', 'branching'],
      requirements: 'Add the database client and required tools to PATH.',
      credentials: hosted ? [`${cleanSlug.toUpperCase()}_API_KEY`] : [],
    },
    null,
    2,
  );
  const lifecycleLines = hosted
    ? [
        '# Hosted systems use the engine connector and have no local server scripts.',
        '# Configure credentials and client location before a maintainer runs this service.',
      ]
    : [
        `# Add server scripts under dblib/systems/${cleanSlug}/:`,
        '# install is optional; start, check, and stop are required.',
        '# Use DBFORK_STATE_DIR for PID and recovery files.',
        '# The leaderboard invokes these packaged files through bash.',
      ];
  return {
    ok: true,
    script: [
      '# Run this section in the BranchBench2 engine checkout.',
      `mkdir -p dblib/systems/${cleanSlug}`,
      `# Add dblib/systems/${cleanSlug}/adapter.py as a DBToolSuite subclass.`,
      `# Add dblib/systems/${cleanSlug}/connector.py using dblib.connector.Connector.`,
      '# Export the connector class as CONNECTOR; the engine discovers this package.',
      '# Add focused adapter and connector tests.',
      '# Implement provider operations; do not change workload semantics.',
      `cat <<'EOF' > dblib/systems/${cleanSlug}/system.json`,
      sysJson,
      'EOF',
      `# Add dblib/systems/${cleanSlug}/README.md.`,
      ...lifecycleLines,
      '# Verify the standalone CLI against a disposable database, then open the engine PR.',
      'uv run --frozen python -m microbench.runner2 --help',
      'uv run --frozen python -m macrobench.runner --help',
      'uv run --frozen python -m microbench.verbs --help',
      'uv run --frozen python -m pytest',
      '# The database maker opens only this engine PR.',
      '# After merge, the Alpha benchmark workflow updates the engine pin and lockfile.',
      '# Changed self-hosted systems run automatically when the controller is online.',
      '# Hosted services need a separately configured run. Maintainers can also run alpha manually:',
      `AWS_PROFILE=daplab ./leaderboard/aws_alpha.sh run --daplab-project <project> --owner <uni> --daplab-account-id <account-id> --preset mini --lane micro --systems ${cleanSlug}`,
      '# GitHub serializes alpha workflow runs. Do not run the local CLI while that workflow is active.',
    ].join('\n'),
  };
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((item: unknown) => typeof item === 'string');

export function readWizardData(
  catalog: unknown,
  suite: unknown,
): WizardData | null {
  if (
    !object(catalog) ||
    !object(suite) ||
    !object(suite.dataset) ||
    !object(suite.dataset.row_counts)
  )
    return null;
  if (
    typeof suite.tries !== 'number' ||
    typeof suite.table !== 'string' ||
    !Array.isArray(suite.rows)
  )
    return null;
  if (
    !suite.rows.every(
      (row: unknown): row is { op: string } =>
        object(row) && typeof row.op === 'string',
    )
  )
    return null;
  const rowCounts: Record<string, number> = {};
  for (const [table, count] of Object.entries(suite.dataset.row_counts)) {
    if (typeof count !== 'number' || !Number.isFinite(count)) return null;
    rowCounts[table] = count;
  }
  if (rowCounts[suite.table] === undefined) return null;
  const systems: Record<string, SystemInfo> = {};
  for (const [key, value] of Object.entries(catalog)) {
    if (
      !object(value) ||
      typeof value.system !== 'string' ||
      (value.hosted !== 'yes' && value.hosted !== 'no') ||
      !strings(value.tags) ||
      typeof value.requirements !== 'string' ||
      !strings(value.credentials)
    )
      return null;
    systems[key] = {
      system: value.system,
      hosted: value.hosted,
      tags: value.tags,
      requirements: value.requirements,
      credentials: value.credentials,
    };
  }
  return {
    systems,
    suite: {
      tries: suite.tries,
      table: suite.table,
      rows: suite.rows,
      dataset: { row_counts: rowCounts },
    },
  };
}

export interface PreviewResponse {
  readonly script: string;
  readonly can_launch: boolean;
}

export function readPreviewResponse(value: unknown): PreviewResponse | null {
  return object(value) &&
    typeof value.script === 'string' &&
    typeof value.can_launch === 'boolean'
    ? { script: value.script, can_launch: value.can_launch }
    : null;
}

export function responseMessage(
  value: unknown,
  key: 'error' | 'message',
  fallback: string,
): string {
  return object(value) && typeof value[key] === 'string'
    ? value[key]
    : fallback;
}
