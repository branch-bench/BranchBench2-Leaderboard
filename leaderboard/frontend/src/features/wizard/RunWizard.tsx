import { useMemo, useRef, useState } from 'react';
import { useCopy, useLaunch, usePreview } from './hooks';
import {
  commandsFor,
  launchStatus,
  submissionScaffold,
  systemChoices,
  type RunConfig,
  type Settings,
  type WizardData,
} from './model';
import {
  DatabaseSection,
  EnvironmentSection,
  Intro,
  ModeSection,
  PresetSection,
  ReviewSection,
  RunSteps,
  SubmissionSection,
  SuiteSection,
} from './sections';

/**
 * The local run wizard. The page builds a script from the settings; on the local launcher the server prepares the
 * script it will run, and Run in Terminal launches only that reviewed script, after an explicit click.
 */
export function RunWizard({ data }: { readonly data: WizardData }) {
  const choices = useMemo(() => systemChoices(data.systems), [data.systems]);
  const [settings, setSettings] = useState<Settings>(() => ({
    mode: 'existing',
    suite: window.location.hash === '#agent-workflows' ? 'macro' : 'micro',
    database: Object.hasOwn(data.systems, 'dolt_mysql')
      ? 'dolt_mysql'
      : (choices[0]?.[0] ?? ''),
    machine: '',
    preset: 'mini',
    customName: 'MyForkDB',
    customSlug: 'myforkdb',
    customHosted: false,
  }));
  const formRef = useRef<HTMLFormElement>(null),
    scriptRef = useRef<HTMLElement>(null);
  const submit = settings.mode === 'submit',
    macro = settings.suite === 'macro',
    selected = data.systems[settings.database],
    hosted = submit ? settings.customHosted : selected?.hosted === 'yes',
    localLauncher =
      window.location.protocol === 'http:' &&
      window.location.hostname === '127.0.0.1';
  const config = useMemo<RunConfig>(
    () => ({
      systems: settings.database ? [settings.database] : [],
      machine: settings.machine,
      location: '',
      ...(macro ? { suite: 'macro' as const, preset: settings.preset } : {}),
    }),
    [settings.database, settings.machine, settings.preset, macro],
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
        macro ? { preset: settings.preset } : null,
      );
  const preview = usePreview(
    config,
    key,
    macro && !submit && localLauncher && scriptResult.ok,
  );
  const remote = submit || !macro ? null : preview.remote,
    prepared = remote?.kind === 'ready' ? remote : null,
    script = scriptResult.ok
      ? (prepared?.prepared.script ?? scriptResult.script)
      : `# ${scriptResult.error}`;
  const launcher = useLaunch(),
    copier = useCopy(script, scriptRef);
  /** A changed setting invalidates the reviewed script, the launch result and the copy status. */
  const update = (patch: Partial<Settings>) => {
    if (launcher.isPending()) return;
    preview.discard();
    setSettings((previous) => ({ ...previous, ...patch }));
    launcher.reset();
    copier.reset();
  };
  const run = () => {
    if (
      !prepared?.canLaunch ||
      launcher.isPending() ||
      !formRef.current?.reportValidity()
    )
      return;
    void launcher.run(prepared.prepared);
  };
  const busy = launcher.launch.kind === 'opening',
    opened = launcher.launch.kind === 'opened';
  return (
    <main className="shell" id="wizard">
      <Intro settings={settings} />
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
          <ModeSection settings={settings} onChange={update} />
          <SuiteSection settings={settings} onChange={update} />
          <DatabaseSection
            settings={settings}
            onChange={update}
            choices={choices}
            selected={selected}
          />
          <SubmissionSection settings={settings} onChange={update} />
          <PresetSection settings={settings} onChange={update} />
          <EnvironmentSection
            settings={settings}
            onChange={update}
            hosted={hosted}
            selected={selected}
          />
        </fieldset>
        <ReviewSection
          script={script}
          scriptRef={scriptRef}
          canCopy={scriptResult.ok}
          copied={copier.copied}
          copyStatus={copier.status}
          onCopy={() => void copier.copy()}
          status={
            !macro && !submit && scriptResult.ok
              ? {
                  state: 'info',
                  message:
                    'Copy the microbenchmark script and run it in your terminal.',
                }
              : launchStatus({
                  launch: launcher.launch,
                  script: scriptResult,
                  submit,
                  remote,
                  localLauncher,
                  machine: settings.machine,
                })
          }
          setupVisible={
            macro &&
            !submit &&
            (!localLauncher || (remote?.kind === 'error' && remote.unavailable))
          }
          macro={macro}
          launch={{
            enabled:
              Boolean(prepared?.canLaunch) &&
              !submit &&
              !busy &&
              !opened &&
              scriptResult.ok,
            busy,
            opened,
          }}
          onRun={run}
        />
      </form>
      <RunSteps macro={macro} />
    </main>
  );
}
