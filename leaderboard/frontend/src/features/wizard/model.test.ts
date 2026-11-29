import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  commandsFor,
  launchStatus,
  presetName,
  readPreviewResponse,
  readWizardData,
  submissionScaffold,
  systemChoices,
  systemDisplaySlug,
} from './model';
import type { ScriptResult, SystemInfo } from './model';

const local: SystemInfo = {
  system: 'Dolt',
  hosted: 'no',
  tags: ['MySQL protocol'],
  requirements: 'Dolt CLI on PATH.',
  credentials: [],
};
const hosted: SystemInfo = {
  system: 'Neon',
  hosted: 'yes',
  tags: ['Postgres protocol'],
  requirements: 'psql on PATH.',
  credentials: ['NEON_API_KEY_ORG'],
};
const catalog = {
  dolt: { ...local, system: 'Doltgres' },
  dolt_mysql: local,
  neon: hosted,
};

function scriptOf(result: ScriptResult): string {
  if (!result.ok) throw new Error(result.error);
  return result.script;
}

describe('wizard scripts', () => {
  it('runs micro systems in order and stops after the first failure', () => {
    const script = scriptOf(
      commandsFor(catalog, ['dolt', 'dolt_mysql'], 'bench-01'),
    );
    expect(script).toBe(
      "python -m leaderboard.verbs dolt --scale 1 --machine 'bench-01' &&\npython -m leaderboard.verbs dolt --scale 2 --machine 'bench-01' &&\npython -m leaderboard.verbs dolt --scale 4 --machine 'bench-01' &&\npython -m leaderboard.verbs dolt --scale 8 --machine 'bench-01' &&\npython -m leaderboard.verbs dolt_mysql --scale 1 --machine 'bench-01' &&\npython -m leaderboard.verbs dolt_mysql --scale 2 --machine 'bench-01' &&\npython -m leaderboard.verbs dolt_mysql --scale 4 --machine 'bench-01' &&\npython -m leaderboard.verbs dolt_mysql --scale 8 --machine 'bench-01' &&\npython -m leaderboard.site --phase local",
    );
    const result = spawnSync(
      '/bin/bash',
      [
        '-c',
        'python() { if [ "$3" = dolt ]; then return 3; fi; printf "%s\\n" "$*"; };\n' +
          script,
      ],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(3);
    expect(result.stdout).toBe('');
  });

  it.each([
    [0, 0, 0, 0],
    [3, 7, 0, 3],
    [0, 0, 2, 2],
    [3, 0, 2, 3],
    [0, 7, 2, 7],
  ])(
    'keeps the first macro failure and always rebuilds (%i, %i, %i)',
    (first, second, build, expected) => {
      const script = scriptOf(
        commandsFor(catalog, ['dolt', 'dolt_mysql'], 'bench-01', {
          preset: 'mini',
        }),
      );
      const fakePython = `python() { printf '%s\\n' "$2"; case "$3" in dolt) return ${first};; dolt_mysql) return ${second};; esac; return ${build}; };\n`;
      const result = spawnSync('/bin/bash', ['-c', fakePython + script], {
        encoding: 'utf8',
      });
      expect(result.status).toBe(expected);
      expect(result.stdout.trim().split('\n')).toEqual([
        'leaderboard.run_macro',
        'leaderboard.run_macro',
        'leaderboard.site',
      ]);
      expect(script).not.toMatch(/--allow-dirty|--scenarios/);
    },
  );

  it('uses the engine branch-operation runner for managed databases', () => {
    const script = scriptOf(commandsFor(catalog, ['neon'], 'bench-01'));
    expect(script).toContain(
      "leaderboard.verbs neon --scale 1 --machine 'bench-01' --allow-hosted",
    );
  });

  it.each([
    [[], 'bench-01', null, /database/],
    [['unknown'], 'bench-01', null, /database/],
    [['dolt'], '', null, /machine name/],
    [['dolt'], 'bad; command', null, /machine/],
    [['dolt'], 'a'.repeat(65), null, /machine/],
    [['neon'], 'bench-01', { preset: 'mini' }, /local databases/],
    [['dolt'], 'bench-01', { preset: 'huge' }, /Quick \(mini\) or Full/],
  ] as const)(
    'rejects invalid command inputs %#',
    (systems, machine, macro, error) => {
      const result = commandsFor(catalog, systems, machine, macro);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(error);
    },
  );

  it('standardizes preset display labels to Quick (mini) and Full', () => {
    expect(presetName('mini')).toBe('Quick (mini)');
    expect(presetName('full')).toBe('Full');
  });

  it('prepares one complete engine contribution and states the automation boundary', () => {
    const script = scriptOf(submissionScaffold('AcmeDB', 'acmedb', false));
    expect(script).toContain('dblib/systems/acmedb/adapter.py');
    expect(script).toContain('dblib/systems/acmedb/connector.py');
    expect(script).toContain('Export the connector class as CONNECTOR');
    expect(script).toContain('"system": "AcmeDB"');
    expect(script).toContain('"credentials": []');
    expect(script).toContain('uv run --frozen python -m pytest');
    expect(script).toContain(
      'The leaderboard imports each completed run and lists the system without another step.',
    );
    expect(script.indexOf('adapter.py')).toBeLessThan(
      script.indexOf('run-benchmarks workflow measures changed'),
    );
    expect(script).not.toContain('leaderboard/systems/');
    // The benchmark runs in the engine repository now, so the scaffold names no leaderboard AWS command.
    expect(script).not.toMatch(/AWS_PROFILE|aws_alpha|aws_runner/);
  });

  it('keeps hosted contributions separate from automatic benchmark launch', () => {
    const script = scriptOf(submissionScaffold('HostedDB', 'hosteddb', true));
    expect(script).toContain('HOSTEDDB_API_KEY');
    expect(script).toContain(
      'Hosted services need a separately configured run.',
    );
    expect(script).not.toMatch(/^python -m leaderboard\.run(?:_macro)? /m);
    expect(script).not.toContain('# Add server scripts');
  });

  it.each(['bad-slug!', '__proto__', '1db'])(
    'rejects invalid adapter ID %s',
    (id) => {
      expect(submissionScaffold('AcmeDB', id, false).ok).toBe(false);
    },
  );

  it('orders local systems before managed services and uses display identities for icons', () => {
    expect(systemChoices(catalog).map(([key]) => key)).toEqual([
      'dolt_mysql',
      'dolt',
      'neon',
    ]);
    expect([local, catalog.dolt].map(systemDisplaySlug)).toEqual([
      'dolt',
      'doltgres',
    ]);
  });
});

describe('wizard data boundaries', () => {
  it('reads the system catalog independently of connector suite metadata', () => {
    expect(readWizardData(catalog)).toEqual({ systems: catalog });
    expect(
      readWizardData({ dolt: { ...local, credentials: 'not a list' } }),
    ).toBeNull();
    expect(readWizardData(null)).toBeNull();
  });

  it('requires an exact script and explicit launch capability from the preview endpoint', () => {
    expect(
      readPreviewResponse({ script: 'reviewed script', can_launch: false }),
    ).toEqual({ script: 'reviewed script', can_launch: false });
    expect(readPreviewResponse({ script: 'reviewed script' })).toBeNull();
    expect(readPreviewResponse({ script: [], can_launch: true })).toBeNull();
  });
});

describe('launch status', () => {
  const ok = { ok: true as const, script: 'echo' };
  const ready = (canLaunch: boolean) => ({
    key: 'k',
    kind: 'ready' as const,
    prepared: {
      systems: ['dolt'],
      machine: 'm',
      suite: 'macro' as const,
      preset: 'mini' as const,
      script: 'echo',
    },
    canLaunch,
  });
  const base = {
    launch: { kind: 'idle' as const },
    script: ok,
    submit: false,
    remote: null,
    localLauncher: true,
    machine: 'm',
  };

  it('reports a launch before a script problem and the launcher state', () => {
    expect(
      launchStatus({
        ...base,
        launch: { kind: 'error', error: 'Could not open Terminal.' },
        script: { ok: false, error: 'Use a valid machine name.' },
      }),
    ).toEqual({ message: 'Could not open Terminal.', state: 'error' });
    expect(
      launchStatus({ ...base, launch: { kind: 'opened', message: 'Opened.' } }),
    ).toEqual({ message: 'Opened.', state: 'success' });
  });

  it('flags a script problem as an error only once the reader has typed a machine name or is submitting', () => {
    const invalid = { ok: false as const, error: 'Enter a machine name.' };
    expect(launchStatus({ ...base, script: invalid, machine: '' })).toEqual({
      message: 'Enter a machine name.',
      state: 'info',
    });
    expect(launchStatus({ ...base, script: invalid }).state).toBe('error');
    expect(
      launchStatus({ ...base, script: invalid, machine: '', submit: true })
        .state,
    ).toBe('error');
  });

  it('follows the local launcher: waiting, ready, or unable to launch on this platform', () => {
    expect(launchStatus(base).message).toBe(
      'Updating the script for this machine…',
    );
    expect(launchStatus({ ...base, localLauncher: false }).message).toBe(
      'Start the local launcher below to enable Run in Terminal.',
    );
    expect(launchStatus({ ...base, remote: ready(true) })).toEqual({
      message: 'Ready to open a new Terminal window.',
      state: 'success',
    });
    expect(launchStatus({ ...base, remote: ready(false) })).toEqual({
      message:
        'One-click launch requires macOS. You can copy the script instead.',
      state: 'info',
    });
  });
});
