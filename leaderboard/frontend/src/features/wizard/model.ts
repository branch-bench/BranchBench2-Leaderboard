import { z } from 'zod';

const strings = z.array(z.string());
const systemInfo = z.object({
  system: z.string(),
  hosted: z.enum(['yes', 'no']),
  tags: strings,
  requirements: z.string(),
  credentials: strings,
});
const wizardSuite = z
  .object({
    tries: z.number(),
    table: z.string(),
    rows: z.array(z.object({ op: z.string() })),
    dataset: z.object({ row_counts: z.record(z.string(), z.number()) }),
  })
  .refine((suite) => Object.hasOwn(suite.dataset.row_counts, suite.table));
const wizardData = z.object({
  systems: z.record(z.string(), systemInfo),
  suite: wizardSuite,
});
export type SystemInfo = Readonly<z.infer<typeof systemInfo>>;
export type WizardSuite = Readonly<z.infer<typeof wizardSuite>>;
export type WizardData = Readonly<z.infer<typeof wizardData>>;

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

export interface Settings {
  readonly mode: 'existing' | 'submit';
  readonly suite: 'micro' | 'macro';
  readonly database: string;
  readonly machine: string;
  readonly location: string;
  readonly preset: Preset;
  readonly customName: string;
  readonly customSlug: string;
  readonly customHosted: boolean;
}

/** The local launcher's answer for the settings whose key it carries. */
export type RemotePreview =
  | {
      readonly key: string;
      readonly kind: 'ready';
      readonly prepared: PreparedRun;
      readonly canLaunch: boolean;
    }
  | {
      readonly key: string;
      readonly kind: 'error';
      readonly error: string;
      readonly unavailable: boolean;
    };
export type LaunchState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'opening' }
  | { readonly kind: 'opened'; readonly message: string }
  | { readonly kind: 'error'; readonly error: string };

export const presetName = (preset: Preset) =>
  preset === 'full' ? 'Full' : 'Quick';

/** The one status line under the script: a launch first, then a script problem, then the launcher's state. */
export function launchStatus({
  launch,
  script,
  submit,
  remote,
  localLauncher,
  machine,
}: {
  launch: LaunchState;
  script: ScriptResult;
  submit: boolean;
  /** The launcher's answer for the current settings, if any. */
  remote: RemotePreview | null;
  localLauncher: boolean;
  machine: string;
}): { readonly message: string; readonly state: 'error' | 'success' | 'info' } {
  const prepared = remote?.kind === 'ready' ? remote : null;
  const message =
    launch.kind === 'opening'
      ? 'Opening your reviewed script in Terminal…'
      : launch.kind === 'opened'
        ? launch.message
        : launch.kind === 'error'
          ? launch.error
          : !script.ok
            ? script.error
            : submit
              ? 'Complete the engine system package and open one engine PR. After merge, the Alpha benchmark workflow updates the pin and benchmarks changed self-hosted systems.'
              : remote?.kind === 'error'
                ? remote.error
                : prepared
                  ? prepared.canLaunch
                    ? 'Ready to open a new Terminal window.'
                    : 'One-click launch requires macOS. You can copy the script instead.'
                  : localLauncher
                    ? 'Updating the script for this machine…'
                    : 'Start the local launcher below to enable Run in Terminal.';
  const state =
    launch.kind === 'error' ||
    remote?.kind === 'error' ||
    (!script.ok && (submit || Boolean(machine)))
      ? 'error'
      : launch.kind === 'opened' || prepared?.canLaunch
        ? 'success'
        : 'info';
  return { message, state };
}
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

/** The published systems and suite the wizard needs, or null when data.js is missing or malformed. */
export const readWizardData = (systems: unknown, suite: unknown) =>
  wizardData.safeParse({ systems, suite }).data ?? null;

/** The launcher's reviewed script and whether it can open Terminal, or null for any other answer. */
export const readPreviewResponse = (value: unknown) =>
  z.object({ script: z.string(), can_launch: z.boolean() }).safeParse(value)
    .data ?? null;

export const responseMessage = (
  value: unknown,
  key: 'error' | 'message',
  fallback: string,
) => z.object({ [key]: z.string() }).safeParse(value).data?.[key] ?? fallback;
