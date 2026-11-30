import { useEffect, useState } from 'react';
import { z } from 'zod/mini';

const reportSchema = z.object({
  checked: z.string(),
  batches: z.array(
    z.object({
      id: z.string(),
      started: z.string(),
      phase: z.string(),
      settings: z.string(),
      steps: z.number(),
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

function timestamp(value: string) {
  return new Date(value).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function ProgressView() {
  const [report, setReport] = useState<z.infer<typeof reportSchema> | null>(
    null,
  );
  const [unavailable, setUnavailable] = useState(false);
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
        setReport(next);
        setUnavailable(false);
      } catch {
        if (controller.signal.aborted) return;
        setUnavailable(true);
      }
      timer = window.setTimeout(refresh, 60_000);
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <section aria-label="Manual benchmark runs" className="progress-view">
      {unavailable && (
        <p role="status">
          Status unavailable. {report && 'Showing the last report.'}
        </p>
      )}
      {!report && !unavailable && <p role="status">Loading progress…</p>}
      {report && (
        <p>
          Last checked{' '}
          <time dateTime={report.checked}>{timestamp(report.checked)}</time>.
        </p>
      )}
      {report?.batches.length === 0 && (
        <p>No manual benchmark runs recorded.</p>
      )}
      {report?.batches.map((batch) => (
        <section key={batch.id} className="progress-batch">
          <h2>
            {batch.phase === 'prod' ? 'Prod' : 'Alpha'} batch{' '}
            <code>{batch.id.slice(0, 12)}</code>
          </h2>
          <p>
            Started{' '}
            <time dateTime={batch.started}>{timestamp(batch.started)}</time> ·{' '}
            {batch.settings}
          </p>
          <div className="scroll">
            <table
              aria-label={
                'Database progress for batch ' + batch.id.slice(0, 12)
              }
            >
              <thead>
                <tr>
                  <th scope="col">Database</th>
                  <th scope="col">Steps finished</th>
                  <th scope="col">Status</th>
                  <th scope="col">On this leaderboard</th>
                </tr>
              </thead>
              <tbody>
                {batch.workers.map((worker) => (
                  <tr key={worker.system}>
                    <th scope="row">{worker.system}</th>
                    <td>
                      {worker.done === null ? (
                        'Unknown'
                      ) : (
                        <div className="progress-count">
                          <progress
                            aria-label={worker.system + ' steps finished'}
                            value={worker.done}
                            max={batch.steps}
                          />
                          <span>
                            {worker.done}/{batch.steps}
                          </span>
                        </div>
                      )}
                    </td>
                    <td>{worker.status}</td>
                    <td>{worker.publication}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </section>
  );
}
