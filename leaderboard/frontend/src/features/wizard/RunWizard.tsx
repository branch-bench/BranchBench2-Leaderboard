import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  commandsFor,
  readPreviewResponse,
  responseMessage,
  SCENARIOS,
  submissionScaffold,
  systemChoices,
  systemDisplaySlug,
} from './model';
import type { PreparedRun, Preset, RunConfig, WizardData } from './model';

interface Settings {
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

type RemotePreview =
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
type LaunchState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'opening' }
  | { readonly kind: 'opened'; readonly message: string }
  | { readonly kind: 'error'; readonly error: string };

interface OptionProps {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: () => void;
  readonly title: string;
  readonly children: ReactNode;
}

function Option({
  id,
  name,
  value,
  checked,
  disabled,
  onChange,
  title,
  children,
}: OptionProps) {
  return (
    <label className="option-card">
      <input
        id={id}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <strong>{title}</strong>
      <span>{children}</span>
    </label>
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

export function RunWizard({ data }: { readonly data: WizardData }) {
  const choices = useMemo(() => systemChoices(data.systems), [data.systems]);
  const [settings, setSettings] = useState<Settings>(() => ({
    mode: 'existing',
    suite: window.location.hash === '#agent-workflows' ? 'macro' : 'micro',
    database: Object.hasOwn(data.systems, 'dolt_mysql')
      ? 'dolt_mysql'
      : (choices[0]?.[0] ?? ''),
    machine: '',
    location: '',
    preset: 'mini',
    customName: 'MyForkDB',
    customSlug: 'myforkdb',
    customHosted: false,
  }));
  const [remote, setRemote] = useState<RemotePreview | null>(null);
  const [launch, setLaunch] = useState<LaunchState>({ kind: 'idle' });
  const [copyStatus, setCopyStatus] = useState('');
  const [copied, setCopied] = useState(false);
  const previewVersion = useRef(0);
  const launching = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const scriptRef = useRef<HTMLElement>(null);
  const submit = settings.mode === 'submit';
  const macro = settings.suite === 'macro';
  const selected = data.systems[settings.database];
  const hosted = submit ? settings.customHosted : selected?.hosted === 'yes';
  const localLauncher =
    window.location.protocol === 'http:' &&
    window.location.hostname === '127.0.0.1';
  const config = useMemo<RunConfig>(
    () => ({
      systems: settings.database ? [settings.database] : [],
      machine: settings.machine,
      location: !submit && hosted ? settings.location.trim() : '',
      ...(macro ? { suite: 'macro' as const, preset: settings.preset } : {}),
    }),
    [
      settings.database,
      settings.machine,
      settings.location,
      settings.preset,
      submit,
      hosted,
      macro,
    ],
  );
  const key = JSON.stringify(config);
  const scriptResult = submit
    ? submissionScaffold(
        settings.customName,
        settings.customSlug,
        settings.customHosted,
      )
    : commandsFor(
        data.systems,
        config.systems,
        config.machine,
        config.location,
        macro ? { preset: settings.preset } : null,
      );
  const activeRemote = remote?.key === key && !submit ? remote : null;
  const prepared = activeRemote?.kind === 'ready' ? activeRemote : null;
  const script = scriptResult.ok
    ? (prepared?.prepared.script ?? scriptResult.script)
    : `# ${scriptResult.error}`;

  function update(patch: Partial<Settings>) {
    if (launching.current) return;
    previewVersion.current += 1;
    setSettings((previous) => ({ ...previous, ...patch }));
    setRemote(null);
    setLaunch({ kind: 'idle' });
    setCopyStatus('');
    setCopied(false);
  }

  useEffect(() => {
    if (submit || !localLauncher || !scriptResult.ok) return;
    const version = previewVersion.current;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch('/api/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config),
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(5000),
            ]),
          });
          const result: unknown = await response.json();
          if (controller.signal.aborted || version !== previewVersion.current)
            return;
          if (!response.ok) {
            setRemote({
              kind: 'error',
              key,
              error: responseMessage(
                result,
                'error',
                'Unable to prepare this run.',
              ),
              unavailable: false,
            });
            return;
          }
          const preview = readPreviewResponse(result);
          if (!preview) {
            setRemote({
              kind: 'error',
              key,
              error:
                'Local launcher unavailable. Start it below to enable Run in Terminal.',
              unavailable: true,
            });
            return;
          }
          setRemote({
            kind: 'ready',
            key,
            prepared: { ...config, script: preview.script },
            canLaunch: preview.can_launch,
          });
        } catch {
          if (!controller.signal.aborted && version === previewVersion.current)
            setRemote({
              kind: 'error',
              key,
              error:
                'Local launcher unavailable. Start it below to enable Run in Terminal.',
              unavailable: true,
            });
        }
      })();
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [config, key, localLauncher, scriptResult.ok, submit]);

  async function run() {
    if (
      !prepared?.canLaunch ||
      launching.current ||
      !formRef.current?.reportValidity()
    )
      return;
    launching.current = true;
    setLaunch({ kind: 'opening' });
    try {
      const response = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(prepared.prepared),
        signal: AbortSignal.timeout(25000),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        setLaunch({
          kind: 'error',
          error: responseMessage(result, 'error', 'Could not open Terminal.'),
        });
        return;
      }
      setLaunch({
        kind: 'opened',
        message: responseMessage(
          result,
          'message',
          'Opened your reviewed script in Terminal.',
        ),
      });
    } catch (error: unknown) {
      const uncertain =
        error instanceof Error &&
        ['TypeError', 'TimeoutError'].includes(error.name);
      setLaunch({
        kind: 'error',
        error: uncertain
          ? 'Could not confirm launch. Check Terminal before retrying, or copy the script.'
          : error instanceof Error
            ? error.message
            : 'Could not open Terminal.',
      });
    } finally {
      launching.current = false;
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(script);
      setCopied(true);
      setCopyStatus('Script copied.');
    } catch {
      if (scriptRef.current) {
        const range = document.createRange();
        range.selectNodeContents(scriptRef.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setCopyStatus('Commands selected. Press Ctrl+C or ⌘C to copy.');
    }
  }

  const presetName = settings.preset === 'full' ? 'Full' : 'Quick';
  const counts = Object.values(data.suite.dataset.row_counts);
  const busy = launch.kind === 'opening';
  const launchMessage =
    launch.kind === 'opening'
      ? 'Opening your reviewed script in Terminal…'
      : launch.kind === 'opened'
        ? launch.message
        : launch.kind === 'error'
          ? launch.error
          : !scriptResult.ok
            ? scriptResult.error
            : submit
              ? 'Complete the engine system package and open one engine PR. After merge, the Alpha benchmark workflow updates the pin and benchmarks changed self-hosted systems.'
              : activeRemote?.kind === 'error'
                ? activeRemote.error
                : prepared
                  ? prepared.canLaunch
                    ? 'Ready to open a new Terminal window.'
                    : 'One-click launch requires macOS. You can copy the script instead.'
                  : localLauncher
                    ? 'Updating the script for this machine…'
                    : 'Start the local launcher below to enable Run in Terminal.';
  const statusState =
    launch.kind === 'error' ||
    activeRemote?.kind === 'error' ||
    (!scriptResult.ok && (submit || Boolean(settings.machine)))
      ? 'error'
      : launch.kind === 'opened' || prepared?.canLaunch
        ? 'success'
        : 'info';
  const setupVisible =
    !submit &&
    (!localLauncher ||
      (activeRemote?.kind === 'error' && activeRemote.unavailable));
  const dataset = macro
    ? `${presetName} workloads on the CH-benCHmark schema, with data generated for each workflow. Each workflow runs in its own bb_<id> database, which the runner creates, seeds and deletes; attempts are saved under leaderboard/<system>/macro/<date>/. ${settings.preset === 'full' ? 'A publishable Full run uses 1 dedicated VM per database.' : 'Quick runs verify your adapter on this machine. A publishable Full run uses 1 dedicated VM per database.'}`
    : `The CH-benCHmark seed, identical for every database: ${counts.reduce((total, count) => total + count, 0).toLocaleString('en-US')} rows across ${counts.length} tables. Reads and writes target ${data.suite.table}, initially ${(data.suite.dataset.row_counts[data.suite.table] ?? 0).toLocaleString('en-US')} rows.`;

  return (
    <main className="shell" id="wizard">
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
        </a>{' '}
        ·{' '}
        <a className="text-link" href="architecture.html">
          1 DB = 1 VM architecture
        </a>
      </p>
      <form
        ref={formRef}
        id="run-form"
        className="wizard-layout"
        onSubmit={(event) => event.preventDefault()}
      >
        <fieldset
          id="run-config"
          className="wizard-card wizard-config"
          disabled={busy}
        >
          <legend className="sr-only">Benchmark configuration</legend>
          <section className="wizard-section" aria-labelledby="mode-title">
            <h2 id="mode-title">Workflow</h2>
            <fieldset className="option-grid">
              <legend className="sr-only">Workflow</legend>
              <Option
                id="mode-existing"
                name="wizard-mode"
                value="existing"
                checked={!submit}
                onChange={() => update({ mode: 'existing' })}
                title="Run an integrated DB"
              >
                Benchmark 1 database in isolation on this machine.
              </Option>
              <Option
                id="mode-submit"
                name="wizard-mode"
                value="submit"
                checked={submit}
                onChange={() => update({ mode: 'submit' })}
                title="Submit your own DB"
              >
                Prepare one engine PR with the complete system package.
              </Option>
            </fieldset>
          </section>
          <section className="wizard-section" aria-labelledby="suite-title">
            <h2 id="suite-title">Suite</h2>
            <fieldset className="option-grid">
              <legend className="sr-only">Suite</legend>
              <Option
                id="suite-macro"
                name="suite"
                value="macro"
                checked={macro}
                onChange={() => update({ suite: 'macro' })}
                title="Macrobench"
              >
                6 agent workflows on generated data, one attempt each.
              </Option>
              <Option
                id="suite-micro"
                name="suite"
                value="micro"
                checked={!macro}
                onChange={() => update({ suite: 'micro' })}
                title="Microbench"
              >
                8 connector-level operations (branch create and connect, reads,
                writes) on one shared dataset, 3 tries each.
              </Option>
            </fieldset>
          </section>
          <section
            className="wizard-section"
            id="existing-db-section"
            aria-labelledby="databases-title"
            hidden={submit}
          >
            <h2 id="databases-title">Database (1 per run)</h2>
            <p className="wizard-description">
              Select one database to benchmark in isolation. Running one
              database at a time prevents thermal throttling and shared
              page-cache interference.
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
                    onChange={() => update({ database: id })}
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
                    {system.hosted === 'yes'
                      ? 'Managed service'
                      : 'Self-hosted'}
                  </small>
                </label>
              ))}
            </fieldset>
            <p
              id="database-selection"
              className="database-selection"
              role="status"
            >
              {selected
                ? '1 database selected'
                : 'Select at least one database.'}
            </p>
          </section>
          <section
            className="wizard-section"
            id="custom-db-section"
            aria-labelledby="custom-db-title"
            hidden={!submit}
          >
            <h2 id="custom-db-title">Your database metadata</h2>
            <p className="wizard-description">
              Submit the adapter, connector, metadata, lifecycle scripts, and
              tests in one engine PR. After merge, the Alpha benchmark workflow
              updates the engine pin and lockfile. It benchmarks changed
              self-hosted systems when the controller is online. Hosted services
              need a separately configured run. Do not submit local timing
              JSONs. The production target assigns each self-hosted system to
              its own dedicated cloud VM (<code>1 DB = 1 VM</code>), but the
              fleet launcher is not implemented yet.
            </p>
            <div className="wizard-fields">
              <label htmlFor="custom-name">
                Display name
                <input
                  id="custom-name"
                  name="custom-name"
                  maxLength={64}
                  value={settings.customName}
                  onChange={(event) =>
                    update({ customName: event.target.value })
                  }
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
                  onChange={(event) =>
                    update({ customSlug: event.target.value })
                  }
                  disabled={!submit}
                  placeholder="e.g. myforkdb"
                  autoComplete="off"
                  spellCheck={false}
                />
                <span>
                  Start with a lowercase letter. Then use lowercase letters,
                  digits, or underscores in the engine package.
                </span>
              </label>
            </div>
            <fieldset className="option-grid" disabled={!submit}>
              <legend className="sr-only">Hosting model</legend>
              <Option
                id="custom-hosted-no"
                name="custom-hosted"
                value="no"
                checked={!settings.customHosted}
                onChange={() => update({ customHosted: false })}
                title="Self-hosted"
              >
                Targets 1 dedicated reference VM for a production run.
              </Option>
              <Option
                id="custom-hosted-yes"
                name="custom-hosted"
                value="yes"
                checked={settings.customHosted}
                onChange={() => update({ customHosted: true })}
                title="Managed service"
              >
                Cloud service benchmarked with region &amp; RTT badge.
              </Option>
            </fieldset>
          </section>
          <section
            className="wizard-section"
            id="macro-section"
            aria-labelledby="macro-title"
            hidden={!macro}
          >
            <h2 id="macro-title">Workload size</h2>
            <p className="wizard-description">
              Every run covers all six workflows and starts only from committed
              sources. Use Quick locally to verify your adapter. A publishable
              Full run targets an isolated reference VM.
            </p>
            <fieldset className="option-grid" disabled={!macro}>
              <legend className="sr-only">Workload size</legend>
              <Option
                id="preset-mini"
                name="preset"
                value="mini"
                checked={settings.preset === 'mini'}
                onChange={() => update({ preset: 'mini' })}
                title="Quick"
              >
                Small workloads in minutes for local verification.
              </Option>
              <Option
                id="preset-full"
                name="preset"
                value="full"
                checked={settings.preset === 'full'}
                onChange={() => update({ preset: 'full' })}
                title="Full"
              >
                Paper-size workload required for publication. Target: 1
                dedicated VM per database.
              </Option>
            </fieldset>
            <p
              id="macro-selection"
              className="database-selection"
              role="status"
            >
              {macro
                ? `All ${SCENARIOS.length} workflows · ${presetName} workloads`
                : ''}
            </p>
          </section>
          <section
            className="wizard-section"
            aria-labelledby="environment-title"
          >
            <h2 id="environment-title">Environment</h2>
            <p className="wizard-description">
              Name this local machine for local runs, or preview the
              verification script for your database.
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
                  onChange={(event) => update({ machine: event.target.value })}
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
                  onChange={(event) => update({ location: event.target.value })}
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
                  Set these variables in Terminal, or enter them when prompted.
                  The README in the engine system package names them.
                </p>
              </div>
            </details>
            <details className="inline-more">
              <summary>First run? Set up the runner</summary>
              <p>
                Install uv and the database tools listed above. The first sync
                builds the pinned benchmark engine, so it needs git and network
                access.
              </p>
              <pre tabIndex={0} aria-label="Runner setup commands">
                <code>{'uv sync --frozen\nsource .venv/bin/activate'}</code>
              </pre>
              <p>
                On macOS, libpq’s tools may need adding to your PATH. The
                repository README has the full setup.
              </p>
            </details>
          </section>
        </fieldset>
        <section className="wizard-card" aria-labelledby="script-title">
          <div className="wizard-section">
            <h2 id="script-title">Review &amp; run</h2>
            <p className="wizard-description">
              The script updates as you change the settings. Nothing runs until
              you choose Run in Terminal.
            </p>
            <div className="command-card">
              <div>
                <span>Bash · review each section before running</span>
                <button
                  id="copy-command"
                  type="button"
                  disabled={!scriptResult.ok}
                  onClick={() => void copy()}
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
              data-state={statusState}
            >
              {launchMessage}
            </p>
            <details
              id="launcher-setup"
              className="inline-more"
              open
              hidden={!setupVisible}
            >
              <summary>Enable one-click runs</summary>
              <p>
                Start the local server once from the repository root, then open
                this page from it. The published site has no launcher.
              </p>
              <pre
                tabIndex={0}
                aria-label="Command that starts the local launcher"
              >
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
              disabled={
                !prepared?.canLaunch ||
                submit ||
                busy ||
                launch.kind === 'opened' ||
                !scriptResult.ok
              }
              onClick={() => void run()}
            >
              {busy ? (
                'Opening Terminal…'
              ) : launch.kind === 'opened' ? (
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
      </form>
      <section className="wizard-workflow" aria-labelledby="workflow-title">
        <h2 id="workflow-title">How a run works</h2>
        <p className="wizard-description" id="run-shape">
          {macro
            ? `The selected database runs all ${SCENARIOS.length} workflows, one attempt each, in an isolated run.`
            : `The selected database runs ${data.suite.rows.length} operations, ${data.suite.tries} tries each, in an isolated run.`}
        </p>
        <ol className="run-steps" id="steps-macro" hidden={!macro}>
          <li>
            <strong>Validate.</strong> Check for committed sources, all six
            workflows, a runnable system and a free port. Nothing runs if a
            check fails.
          </li>
          <li>
            <strong>Run each workflow.</strong> Seed the workflow’s own
            database, run its steps and record the completion time.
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
            <strong>Measure.</strong> Time branch, read and write operations
            with identical settings.
          </li>
          <li>
            <strong>Clean up and save.</strong> Remove the run’s resources and
            save timings and run details as JSON.
          </li>
          <li>
            <strong>Rebuild.</strong> Rebuild the leaderboard from valid
            results. Incompatible history is listed with its reason.
          </li>
        </ol>
        <details className="inline-more">
          <summary>How results reach the leaderboard</summary>
          <p>
            The runner saves a JSON result for each database: timing attempts,
            load and setup times, and environment details.{' '}
            <code>python -m leaderboard.site --phase local</code> validates
            every result on this machine, lists incompatible or failed runs with
            their reasons, and builds this machine’s site under{' '}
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
    </main>
  );
}
