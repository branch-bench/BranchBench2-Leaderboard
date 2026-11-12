import { useApp } from '../../app/context';
import { fmt, plural } from '../../domain/format';

export function MicroMethodology() {
  const { bootstrap } = useApp(),
    suite = bootstrap.suite,
    counts = Object.entries(suite.dataset.row_counts);
  return (
    <div id="micro-methodology">
      <details className="disclosure" id="methodology" open>
        <summary id="methodology-summary">How scores work</summary>
        <div className="disclosure-body">
          <dl className="rule-list">
            <div>
              <dt>First query</dt>
              <dd>Time to first query on a new branch.</dd>
            </div>
            <div>
              <dt>Reads &amp; writes</dt>
              <dd>
                Geometric mean of the selected workloads&apos; ratios. At least
                one workload is always counted, and the column header names the
                count.
              </dd>
            </div>
            <div>
              <dt>Load</dt>
              <dd>Load time only; provisioning is excluded.</dd>
            </div>
            <div>
              <dt>Best repeat</dt>
              <dd>The faster of tries 2 and 3; both must succeed.</dd>
            </div>
            <div>
              <dt>Rank</dt>
              <dd>
                By the chosen score only. Tied scores share a rank. There is no
                overall score.
              </dd>
            </div>
          </dl>
          <code className="method-equation">
            ratio = (time + 10 ms) / (fastest + 10 ms)
          </code>
          <p className="fine">
            This suite times connector-level operations. It is not the
            paper&apos;s branch-operation microbenchmark (§4.2). The site shows
            that microbenchmark as Verb scaling.
          </p>
          <p className="fine">
            Load uses no shift. Ranks use unrounded scores. Suite{' '}
            <span id="suite-badge">{suite.suite}</span> ·{' '}
            <span id="method">
              seed {suite.seed} · {suite.chain_length}-branch chain · isolated
              writes
            </span>
            .{' '}
            <a
              className="text-link"
              id="doc-scoring"
              href="architecture.html#what-we-test"
            >
              Suites and cohorts
            </a>
          </p>
        </div>
      </details>
      <dl className="fact-line">
        <div>
          <dt>Dataset</dt>
          <dd id="dataset-size">
            CH-benCHmark seed ·{' '}
            {fmt(counts.reduce((total, [, count]) => total + count, 0))} initial
            rows · {counts.length} tables
          </dd>
        </div>
        <div>
          <dt>Timed table</dt>
          <dd id="dataset-target">
            {suite.table},{' '}
            {plural(suite.dataset.row_counts[suite.table], 'initial row')}; each
            data workload gets its own child branch
          </dd>
        </div>
        <div>
          <dt>Protocol</dt>
          <dd id="workload-protocol">
            {suite.tries} tries per workload · {suite.chain_length}-branch chain
            · batch totals, not per-operation averages
          </dd>
        </div>
      </dl>
      <details className="disclosure" id="dataset-details" open>
        <summary>Tables, checksum and seed</summary>
        <div className="disclosure-body dataset-grid">
          <table className="dataset-table" aria-label="Initial rows per table">
            <thead>
              <tr>
                <th scope="col">Table</th>
                <th scope="col">Initial rows</th>
              </tr>
            </thead>
            <tbody id="dataset-tables">
              {counts.map(([name, count]) => (
                <tr
                  className={name === suite.table ? 'dataset-target' : ''}
                  key={name}
                >
                  <th scope="row">
                    {name}
                    {name === suite.table && (
                      <span className="dataset-target-label">Timed table</span>
                    )}
                  </th>
                  <td>{fmt(count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div>
            <dl className="rule-list">
              <div>
                <dt>SQL seed file</dt>
                <dd>
                  <code id="dataset-path">{suite.dataset.path}</code>
                </dd>
              </div>
              <div>
                <dt>Dataset SHA-256</dt>
                <dd>
                  <code id="dataset-hash">{suite.dataset.sha256}</code>
                </dd>
              </div>
              <div>
                <dt>Suite / workload seed</dt>
                <dd id="dataset-version">
                  {suite.suite} / {suite.seed}
                </dd>
              </div>
            </dl>
            <p className="fine">
              The checksum identifies the exact loaded dataset. The workload
              seed fixes which keys each try targets; it does not generate the
              SQL dump. Load runs once; provisioning is recorded separately and
              never ranked. Hosted timings include network round trips.
            </p>
          </div>
        </div>
      </details>
      <div id="excluded">
        {bootstrap.excluded.length > 0 && (
          <details
            className="disclosure excluded-panel"
            id="excluded-panel"
            open={!bootstrap.data.length}
          >
            <summary>
              {bootstrap.phase === 'prod'
                ? 'Runs without a result'
                : 'Excluded results'}
              <span className="count-badge">{bootstrap.excluded.length}</span>
            </summary>
            <div className="disclosure-body">
              <ul className="excluded-list">
                {bootstrap.excluded.map((record, index) => (
                  <li className="excluded-item" key={record.source ?? index}>
                    {record.source && bootstrap.phase !== 'prod' ? (
                      <a href={record.source}>
                        {record.system} / {record.machine}
                      </a>
                    ) : (
                      <span>
                        {record.system} / {record.machine}
                      </span>
                    )}
                    <span className="excluded-reason">{record.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
