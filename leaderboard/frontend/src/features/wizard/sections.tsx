import type { ReactNode, RefObject } from 'react';
import { KNOWN_WORKFLOW_KEYS } from '../../domain/workflows';
import {
  presetName,
  systemDisplaySlug,
  type Settings,
  type SystemInfo,
  type WizardSuite,
} from './model';

/** Every settings section reads the settings and reports a change as a patch. */
interface SectionProps {
  readonly settings: Settings;
  readonly onChange: (patch: Partial<Settings>) => void;
}

/** One radio group of option cards. */
function Choice<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
  disabled,
}: {
  readonly legend: string;
  readonly name: string;
  readonly value: T;
  readonly options: readonly {
    readonly value: T;
    readonly id: string;
    readonly title: string;
    readonly text: ReactNode;
  }[];
  readonly onChange: (value: T) => void;
  readonly disabled?: boolean;
}) {
  return (
    <fieldset className="option-grid" disabled={disabled}>
      <legend className="sr-only">{legend}</legend>
      {options.map((option) => (
        <label className="option-card" key={option.value}>
          <input
            id={option.id}
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <strong>{option.title}</strong>
          <span>{option.text}</span>
        </label>
      ))}
    </fieldset>
  );
}

function ExternalIcon() {
  return (
    <svg
      className="icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6 3.5h6.5V10M12.5 3.5l-9 9" />
    </svg>
  );
}

export function Intro({
  settings,
  suite,
}: {
  settings: Settings;
  suite: WizardSuite;
}) {
  const macro = settings.suite === 'macro',
    counts = Object.values(suite.dataset.row_counts);
  const dataset = macro
    ? `${presetName(settings.preset)} workloads on the CH-benCHmark schema, with data generated for each workflow. Each workflow runs in its own bb_<id> database, which the runner creates, seeds and deletes; attempts are saved under leaderboard/<system>/macro/<date>/. ${settings.preset === 'full' ? 'A publishable Full run uses 1 dedicated VM per database.' : 'Quick runs verify your adapter on this machine. A publishable Full run uses 1 dedicated VM per database.'}`
    : `The CH-benCHmark seed, identical for every database: ${counts.reduce((total, count) => total + count, 0).toLocaleString('en-US')} rows across ${counts.length} tables. Reads and writes target ${suite.table}, initially ${(suite.dataset.row_counts[suite.table] ?? 0).toLocaleString('en-US')} rows.`;
  return (
    <header className="wizard-intro">
      <h1 className="page-title">
        Run a benchmark{' '}
        <span className="phase-badge" data-phase="local">
          local
        </span>
      </h1>
      <p className="section-description">
        Run a single database in isolation on this machine, or prepare engine
        support and leaderboard registration for the official{' '}
        <code>1 DB = 1 VM</code> leaderboard.
      </p>
      <p className="run-dataset">
        <span id="run-dataset">{dataset}</span>{' '}
        <a
          className="text-link"
          id="run-dataset-link"
          href={macro ? 'index.html#workflows' : 'index.html#methodology'}
        >
          {macro ? 'Workflow definitions' : 'Dataset and measurement protocol'}
        </a>
        ,{' '}
        <a className="text-link" href="architecture.html">
          1 DB = 1 VM architecture
        </a>
      </p>
    </header>
  );
}

export function ModeSection({ settings, onChange }: SectionProps) {
  return (
    <section className="wizard-section" aria-labelledby="mode-title">
      <h2 id="mode-title">Workflow</h2>
      <Choice
        legend="Workflow"
        name="wizard-mode"
        value={settings.mode}
        onChange={(mode) => onChange({ mode })}
        options={[
          {
            value: 'existing',
            id: 'mode-existing',
            title: 'Run an integrated DB',
            text: 'Benchmark 1 database in isolation on this machine.',
          },
          {
            value: 'submit',
            id: 'mode-submit',
            title: 'Submit your own DB',
            text: 'Prepare one engine PR with the complete system package.',
          },
        ]}
      />
    </section>
  );
}

export function SuiteSection({ settings, onChange }: SectionProps) {
  return (
    <section className="wizard-section" aria-labelledby="suite-title">
      <h2 id="suite-title">Suite</h2>
      <Choice
        legend="Suite"
        name="suite"
        value={settings.suite}
        onChange={(suite) => onChange({ suite })}
        options={[
          {
            value: 'macro',
            id: 'suite-macro',
            title: 'Macrobench',
            text: '6 agent workflows on generated data, one attempt each.',
          },
          {
            value: 'micro',
            id: 'suite-micro',
            title: 'Microbench',
            text: '8 connector-level operations (branch create and connect, reads, writes) on one shared dataset, 3 tries each.',
          },
        ]}
      />
    </section>
  );
}

export function DatabaseSection({
  settings,
  onChange,
  choices,
  selected,
}: SectionProps & {
  choices: readonly (readonly [string, SystemInfo])[];
  selected: SystemInfo | undefined;
}) {
  const submit = settings.mode === 'submit';
  return (
    <section
      className="wizard-section"
      id="existing-db-section"
      aria-labelledby="databases-title"
      hidden={submit}
    >
      <h2 id="databases-title">Database (1 per run)</h2>
      <p className="wizard-description">
        Select one database to benchmark in isolation. Running one database at a
        time prevents thermal throttling and shared page-cache interference.
      </p>
      <fieldset
        id="database-options"
        className="option-grid"
        aria-describedby="database-selection"
        disabled={submit}
      >
        <legend className="sr-only">Databases</legend>
        {choices.map(([id, system]) => (
          <label className="option-card" key={id}>
            <input
              id={`database-${id.replaceAll('_', '-')}`}
              type="radio"
              name="database"
              value={id}
              checked={settings.database === id}
              onChange={() => onChange({ database: id })}
            />
            <span
              className="system-icon"
              data-system={systemDisplaySlug(system)}
            >
              {system.system[0]}
            </span>
            <strong>{system.system}</strong>
            <span>
              {system.tags.find((tag) => tag.endsWith(' protocol')) ??
                system.tags[0]}
            </span>
            <small>
              {system.hosted === 'yes' ? 'Managed service' : 'Self-hosted'}
            </small>
          </label>
        ))}
      </fieldset>
      <p id="database-selection" className="database-selection" role="status">
        {selected ? '1 database selected' : 'Select at least one database.'}
      </p>
    </section>
  );
}

export function SubmissionSection({ settings, onChange }: SectionProps) {
  const submit = settings.mode === 'submit';
  return (
    <section
      className="wizard-section"
      id="custom-db-section"
      aria-labelledby="custom-db-title"
      hidden={!submit}
    >
      <h2 id="custom-db-title">Your database metadata</h2>
      <p className="wizard-description">
        Submit the adapter, connector, metadata, lifecycle scripts, and tests in
        one engine PR. After merge, the Alpha benchmark workflow updates the
        engine pin and lockfile. It benchmarks changed self-hosted systems when
        the controller is online. Hosted services need a separately configured
        run. Do not submit local timing JSONs. The production target assigns
        each self-hosted system to its own dedicated cloud VM (
        <code>1 DB = 1 VM</code>), but the fleet launcher is not implemented
        yet.
      </p>
      <div className="wizard-fields">
        <label htmlFor="custom-name">
          Display name
          <input
            id="custom-name"
            name="custom-name"
            maxLength={64}
            value={settings.customName}
            onChange={(event) => onChange({ customName: event.target.value })}
            disabled={!submit}
            placeholder="e.g. MyForkDB"
            autoComplete="off"
          />
          <span>Shown on the leaderboard table and charts.</span>
        </label>
        <label htmlFor="custom-slug">
          Folder / adapter ID
          <input
            id="custom-slug"
            name="custom-slug"
            maxLength={40}
            pattern="[a-z][a-z0-9_]{1,39}"
            value={settings.customSlug}
            onChange={(event) => onChange({ customSlug: event.target.value })}
            disabled={!submit}
            placeholder="e.g. myforkdb"
            autoComplete="off"
            spellCheck={false}
          />
          <span>
            Start with a lowercase letter. Then use lowercase letters, digits,
            or underscores in the engine package.
          </span>
        </label>
      </div>
      <Choice
        legend="Hosting model"
        name="custom-hosted"
        value={settings.customHosted ? 'yes' : 'no'}
        onChange={(hosted) => onChange({ customHosted: hosted === 'yes' })}
        disabled={!submit}
        options={[
          {
            value: 'no',
            id: 'custom-hosted-no',
            title: 'Self-hosted',
            text: 'Targets 1 dedicated reference VM for a production run.',
          },
          {
            value: 'yes',
            id: 'custom-hosted-yes',
            title: 'Managed service',
            text: 'Cloud service benchmarked with region & RTT badge.',
          },
        ]}
      />
    </section>
  );
}

export function PresetSection({ settings, onChange }: SectionProps) {
  const macro = settings.suite === 'macro',
    { preset } = settings;
  return (
    <section
      className="wizard-section"
      id="macro-section"
      aria-labelledby="macro-title"
      hidden={!macro}
    >
      <h2 id="macro-title">Workload size</h2>
      <p className="wizard-description">
        Every run covers all six workflows and starts only from committed
        sources. Use Quick locally to verify your adapter. A publishable Full
        run targets an isolated reference VM.
      </p>
      <Choice
        legend="Workload size"
        name="preset"
        value={preset}
        onChange={(next) => onChange({ preset: next })}
        disabled={!macro}
        options={[
          {
            value: 'mini',
            id: 'preset-mini',
            title: 'Quick',
            text: 'Small workloads in minutes for local verification.',
          },
          {
            value: 'full',
            id: 'preset-full',
            title: 'Full',
            text: 'Paper-size workload required for publication. Target: 1 dedicated VM per database.',
          },
        ]}
      />
      <p id="macro-selection" className="database-selection" role="status">
        {macro
          ? `All ${KNOWN_WORKFLOW_KEYS.length} workflows, ${presetName(preset)} workloads`
          : ''}
      </p>
    </section>
  );
}

export function EnvironmentSection({
  settings,
  onChange,
  hosted,
  selected,
}: SectionProps & { hosted: boolean; selected: SystemInfo | undefined }) {
  const submit = settings.mode === 'submit';
  return (
    <section className="wizard-section" aria-labelledby="environment-title">
      <h2 id="environment-title">Environment</h2>
      <p className="wizard-description">
        Name this local machine for local runs, or preview the verification
        script for your database.
      </p>
      <div className="wizard-fields">
        <label htmlFor="machine">
          Machine name
          <input
            id="machine"
            name="machine"
            required
            maxLength={64}
            pattern="[a-z0-9][a-z0-9._\-]{0,63}"
            placeholder="e.g. workstation-01"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="machine-hint"
            value={settings.machine}
            disabled={submit}
            onChange={(event) => onChange({ machine: event.target.value })}
          />
          <span id="machine-hint">
            Lowercase letters, numbers, dots, underscores, and hyphens.
          </span>
        </label>
        <label
          id="client-field"
          htmlFor="client-location"
          hidden={submit || !hosted}
        >
          Client location
          <input
            id="client-location"
            name="client-location"
            maxLength={120}
            required={!submit && hosted}
            disabled={submit || !hosted}
            placeholder="e.g. US East"
            autoComplete="off"
            value={settings.location}
            onChange={(event) => onChange({ location: event.target.value })}
          />
          <span>
            Where the benchmark machine runs, not the database region.
          </span>
        </label>
      </div>
      <details className="inline-more">
        <summary>Tools &amp; credentials</summary>
        <ul id="database-requirements" className="database-requirements">
          {selected && (
            <li>
              <strong>{selected.system}</strong>
              <div>
                <p>{selected.requirements}</p>
                {selected.credentials.length > 0 && (
                  <div className="credential-names">
                    {selected.credentials.map((name) => (
                      <code key={name}>{name}</code>
                    ))}
                  </div>
                )}
              </div>
            </li>
          )}
        </ul>
        <div id="credential-requirements" hidden={submit || !hosted}>
          <p>
            Set these variables in Terminal, or enter them when prompted. The
            README in the engine system package names them.
          </p>
        </div>
      </details>
      <details className="inline-more">
        <summary>First run? Set up the runner</summary>
        <p>
          Install uv and the database tools listed above. The first sync builds
          the pinned benchmark engine, so it needs git and network access.
        </p>
        <pre tabIndex={0} aria-label="Runner setup commands">
          <code>{'uv sync --frozen\nsource .venv/bin/activate'}</code>
        </pre>
        <p>
          On macOS, libpq’s tools may need adding to your PATH. The repository
          README has the full setup.
        </p>
      </details>
    </section>
  );
}

export function ReviewSection({
  script,
  scriptRef,
  canCopy,
  copied,
  copyStatus,
  onCopy,
  status,
  setupVisible,
  macro,
  launch,
  onRun,
}: {
  script: string;
  scriptRef: RefObject<HTMLElement | null>;
  canCopy: boolean;
  copied: boolean;
  copyStatus: string;
  onCopy: () => void;
  status: { readonly message: string; readonly state: string };
  setupVisible: boolean;
  macro: boolean;
  /** The Run in Terminal button's state: whether it can run, and the launch under way or done. */
  launch: {
    readonly enabled: boolean;
    readonly busy: boolean;
    readonly opened: boolean;
  };
  onRun: () => void;
}) {
  return (
    <section className="wizard-review" aria-labelledby="script-title">
      <div className="wizard-section">
        <h2 id="script-title">Review &amp; run</h2>
        <p className="wizard-description">
          The script updates as you change the settings. Nothing runs until you
          choose Run in Terminal.
        </p>
        <div className="command-card">
          <div>
            <span>Bash, review each section before running</span>
            <button
              id="copy-command"
              type="button"
              disabled={!canCopy}
              onClick={onCopy}
            >
              {copied ? 'Copied' : 'Copy script'}
            </button>
          </div>
          <pre tabIndex={0} role="region" aria-label="Benchmark script">
            <code id="run-command" ref={scriptRef}>
              {script}
            </code>
          </pre>
        </div>
        <p
          className="copy-status"
          id="copy-status"
          role="status"
          aria-live="polite"
        >
          {copyStatus}
        </p>
        <p
          id="launch-status"
          className="launch-status"
          role="status"
          aria-live="polite"
          data-state={status.state}
        >
          {status.message}
        </p>
        <details
          id="launcher-setup"
          className="inline-more"
          open
          hidden={!setupVisible}
        >
          <summary>Enable one-click runs</summary>
          <p>
            Start the local server once from the repository root, then open this
            page from it. The published site has no launcher.
          </p>
          <pre tabIndex={0} aria-label="Command that starts the local launcher">
            <code>python -m leaderboard.serve --phase local</code>
          </pre>
          <p>
            A page opened as a file can show the script but cannot open
            Terminal.
          </p>
        </details>
        <p className="wizard-run-note" id="run-note">
          {macro
            ? 'Commit source changes first: a run from uncommitted sources fails validation and does not start. The local leaderboard is rebuilt even when a run fails. One engine PR adds the complete database package. After merge, the Alpha benchmark workflow updates the engine pin and lockfile. Production execution remains a separate maintainer step until fleet automation exists.'
            : 'Commit source changes first. Terminal prompts for missing service credentials with input hidden. Database support comes from the pinned engine revision. Production execution remains a separate maintainer step until fleet automation exists.'}
        </p>
      </div>
      <footer className="wizard-actions">
        <a className="text-link" href="index.html">
          View leaderboard
        </a>
        <button
          id="run-benchmark"
          className="button button-primary"
          type="button"
          disabled={!launch.enabled}
          onClick={onRun}
        >
          {launch.busy ? (
            'Opening Terminal…'
          ) : launch.opened ? (
            'Opened in Terminal'
          ) : (
            <>
              Run in Terminal
              <ExternalIcon />
            </>
          )}
        </button>
      </footer>
    </section>
  );
}

export function RunSteps({
  macro,
  suite,
}: {
  macro: boolean;
  suite: WizardSuite;
}) {
  return (
    <section className="wizard-workflow" aria-labelledby="workflow-title">
      <h2 id="workflow-title">How a run works</h2>
      <p className="wizard-description" id="run-shape">
        {macro
          ? `The selected database runs all ${KNOWN_WORKFLOW_KEYS.length} workflows, one attempt each, in an isolated run.`
          : `The selected database runs ${suite.rows.length} operations, ${suite.tries} tries each, in an isolated run.`}
      </p>
      <ol className="run-steps" id="steps-macro" hidden={!macro}>
        <li>
          <strong>Validate.</strong> Check for committed sources, all six
          workflows, a runnable system and a free port. Nothing runs if a check
          fails.
        </li>
        <li>
          <strong>Run each workflow.</strong> Seed the workflow’s own database,
          run its steps and record the completion time.
        </li>
        <li>
          <strong>Verify and clean up.</strong> Check the workflow’s results,
          delete its database and save the attempt’s evidence as JSON.
        </li>
        <li>
          <strong>Rebuild.</strong> Rebuild the leaderboard. A run that fails
          validation is listed below the board with its reason.
        </li>
      </ol>
      <ol className="run-steps" id="steps-micro" hidden={macro}>
        <li>
          <strong>Prepare and load.</strong> Create a temporary database and
          load the shared dataset.
        </li>
        <li>
          <strong>Measure.</strong> Time branch, read and write operations with
          identical settings.
        </li>
        <li>
          <strong>Clean up and save.</strong> Remove the run’s resources and
          save timings and run details as JSON.
        </li>
        <li>
          <strong>Rebuild.</strong> Rebuild the leaderboard from valid results.
          Incompatible history is listed with its reason.
        </li>
      </ol>
      <details className="inline-more">
        <summary>How results reach the leaderboard</summary>
        <p>
          The runner saves a JSON result for each database: timing attempts,
          load and setup times, and environment details.{' '}
          <code>python -m leaderboard.site --phase local</code> validates every
          result on this machine, lists incompatible or failed runs with their
          reasons, and builds this machine’s site under{' '}
          <code>leaderboard/.site/local/</code>. Historical result files are
          kept.
        </p>
        <p>
          Results stay on your machine. The published site is assembled
          separately from the records named in{' '}
          <code>leaderboard/publish.json</code>; nothing run from this page is
          published by it.
        </p>
      </details>
    </section>
  );
}
