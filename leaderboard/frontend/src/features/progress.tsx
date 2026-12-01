import { useEffect, useState } from 'react';
import { z } from 'zod/mini';
import { BrandLogo, Icon } from '../components/icon';

const reportSchema = z.object({
  checked: z.string(),
  batches: z.array(
    z.object({
      id: z.string(),
      started: z.string(),
      phase: z.string(),
      settings: z.string(),
      steps: z.number(),
      active: z.boolean(),
      workers: z.array(
        z.object({
          system: z.string(),
          done: z.nullable(z.number()),
          status: z.string(),
          publication: z.string(),
        }),
      ),
    }),
  ),
});

type Report = z.infer<typeof reportSchema>;

function timestamp(value: string) {
  return new Date(value).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function DatabaseRuns({ batch }: { batch: Report['batches'][number] }) {
  const shortId = batch.id.slice(0, 12);
  return (
    <section
      className="batch-detail"
      id="batch-detail"
      aria-labelledby="database-runs-title"
    >
      <header className="batch-heading">
        <h2 id="database-runs-title">Database runs</h2>
        <span>
          Batch <code>{shortId}</code>
        </span>
      </header>
      <p className="batch-settings">{batch.settings}</p>
      <p className="fine">
        Standard batch: 16 steps (4 scales + 6 scenarios × 2 modes), 6 result
        files.
      </p>
      <table
        className="progress-table database-runs"
        aria-label={'Database progress for batch ' + shortId}
      >
        <thead>
          <tr>
            <th scope="col">Database</th>
            <th scope="col">Measurement steps finished</th>
            <th scope="col">Result files on leaderboard</th>
          </tr>
        </thead>
        <tbody>
          {batch.workers.map((worker) => (
            <tr key={worker.system}>
              <th scope="row">
                {worker.system}
                <small>{worker.status}</small>
              </th>
              <td>
                {batch.steps === 0 ? (
                  'No steps requested'
                ) : worker.done === null ? (
                  'Unknown'
                ) : (
                  <div className="step-progress">
                    <div>
                      <strong>
                        {Math.round((100 * worker.done) / batch.steps)}%
                      </strong>
                      <small>
                        {worker.done}/{batch.steps} steps
                      </small>
                    </div>
                    <progress
                      aria-label={worker.system + ' steps finished'}
                      value={worker.done}
                      max={batch.steps}
                      data-complete={worker.done === batch.steps}
                    />
                  </div>
                )}
              </td>
              <td>{worker.publication}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function ProgressView() {
  const [report, setReport] = useState<Report | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const response = await fetch('progress.json', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Status unavailable');
        const next = reportSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        const batches = next.batches.filter((batch) => batch.phase === 'prod');
        setReport({ checked: next.checked, batches });
        setSelectedId(
          (id) =>
            batches.find((batch) => batch.id === id)?.id ??
            batches[0]?.id ??
            null,
        );
        setUnavailable(false);
      } catch {
        if (controller.signal.aborted) return;
        setUnavailable(true);
      }
      setRefreshing(false);
      timer = window.setTimeout(() => {
        setRefreshing(true);
        void refresh();
      }, 60_000);
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);
  const selected = report?.batches.find((batch) => batch.id === selectedId);
  return (
    <section aria-label="Manual benchmark runs" className="progress-view">
      {unavailable && (
        <p role="status">
          Status unavailable. {report && 'Showing the last report.'}
        </p>
      )}
      {!report && !unavailable && (
        <div className="brand-loading" role="status">
          <span className="brand">
            <BrandLogo />
          </span>
          <p>Loading progress…</p>
        </div>
      )}
      {report?.batches.length === 0 && <p>No benchmark batches recorded.</p>}
      {report && selected && (
        <div className="progress-layout">
          <section aria-labelledby="batch-list-title">
            <h2 id="batch-list-title">Batches</h2>
            <table
              className="progress-table batch-list"
              aria-labelledby="batch-list-title"
            >
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Databases</th>
                  <th scope="col">State</th>
                </tr>
              </thead>
              <tbody>
                {report.batches.map((batch) => (
                  <tr key={batch.id}>
                    <th scope="row">
                      <button
                        type="button"
                        className="batch-choice"
                        aria-pressed={batch.id === selected.id}
                        aria-controls="batch-detail"
                        onClick={() => setSelectedId(batch.id)}
                      >
                        <time dateTime={batch.started}>
                          {timestamp(batch.started)}
                        </time>
                        <code>{batch.id.slice(0, 12)}</code>
                      </button>
                    </th>
                    <td>{batch.workers.length}</td>
                    <td>
                      <span className="batch-state" data-active={batch.active}>
                        {batch.active ? 'Active' : 'Ended'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <DatabaseRuns batch={selected} />
        </div>
      )}
      {report && (
        <p className="progress-checked" aria-busy={refreshing}>
          <Icon kind="refresh" />
          <span>
            Latest report{' '}
            <time dateTime={report.checked}>{timestamp(report.checked)}</time>
          </span>
        </p>
      )}
    </section>
  );
}
