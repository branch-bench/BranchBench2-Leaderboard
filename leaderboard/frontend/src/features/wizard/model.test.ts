import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  commandsFor,
  readPreviewResponse,
  readWizardData,
  shellQuote,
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
      commandsFor(catalog, ['dolt', 'dolt_mysql'], 'bench-01', ''),
    );
    expect(script).toBe(
      "python -m leaderboard.run dolt --machine 'bench-01' &&\npython -m leaderboard.run dolt_mysql --machine 'bench-01' &&\npython -m leaderboard.site --phase local",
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
        commandsFor(catalog, ['dolt', 'dolt_mysql'], 'bench-01', '', {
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

  it('quotes a managed client location without evaluating its shell syntax', () => {
    const location = "O'Brien $(printf injected)";
    const script = scriptOf(
      commandsFor(catalog, ['neon'], 'bench-01', location),
    );
    const result = spawnSync(
      '/bin/bash',
      ['-c', 'python() { printf "[%s]\\n" "$@"; };\n' + script],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`[${location}]`);
    expect(shellQuote("a'b")).toBe("'a'\\''b'");
  });

  it.each([
    [[], 'bench-01', '', null, /database/],
    [['unknown'], 'bench-01', '', null, /database/],
    [['dolt'], '', '', null, /machine name/],
    [['dolt'], 'bad; command', '', null, /machine/],
    [['dolt'], 'a'.repeat(65), '', null, /machine/],
    [['neon'], 'bench-01', '   ', null, /location/],
    [['neon'], 'bench-01', 'US\tEast', null, /location/],
    [['neon'], 'bench-01', 'US East', { preset: 'mini' }, /local databases/],
    [['dolt'], 'bench-01', '', { preset: 'huge' }, /Quick or Full/],
  ] as const)(
    'rejects invalid command inputs %#',
    (systems, machine, location, macro, error) => {
      const result = commandsFor(catalog, systems, machine, location, macro);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(error);
    },
  );

  it('prepares one complete engine contribution and states the automation boundary', () => {
    const script = scriptOf(submissionScaffold('AcmeDB', 'acmedb', false));
    expect(script).toContain('dblib/systems/acmedb/adapter.py');
    expect(script).toContain('dblib/systems/acmedb/connector.py');
    expect(script).toContain('Export the connector class as CONNECTOR');
    expect(script).toContain('"system": "AcmeDB"');
    expect(script).toContain('"credentials": []');
    expect(script).toContain('uv run --frozen python -m pytest');
    expect(script).toContain(
      'GitHub serializes alpha workflow runs. Do not run the local CLI while that workflow is active.',
    );
    expect(script.indexOf('adapter.py')).toBeLessThan(
      script.indexOf('Alpha benchmark workflow updates the engine pin'),
    );
    expect(script).not.toContain('leaderboard/systems/');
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
  const suite = {
    tries: 3,
    table: 'item',
    rows: [{ op: 'read' }],
    dataset: { row_counts: { item: 1000 } },
  };

  it('reads only the required published fields', () => {
    expect(readWizardData(catalog, suite)).toEqual({ systems: catalog, suite });
    expect(
      readWizardData({ dolt: { ...local, credentials: 'not a list' } }, suite),
    ).toBeNull();
    expect(
      readWizardData(catalog, {
        ...suite,
        dataset: { row_counts: { other: 1 } },
      }),
    ).toBeNull();
    expect(readWizardData(catalog, { ...suite, rows: [null] })).toBeNull();
  });

  it('requires an exact script and explicit launch capability from the preview endpoint', () => {
    expect(
      readPreviewResponse({ script: 'reviewed script', can_launch: false }),
    ).toEqual({ script: 'reviewed script', can_launch: false });
    expect(readPreviewResponse({ script: 'reviewed script' })).toBeNull();
    expect(readPreviewResponse({ script: [], can_launch: true })).toBeNull();
  });
});
