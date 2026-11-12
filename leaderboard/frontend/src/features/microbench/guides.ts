import { fmt, plural } from '../../domain/format';
import { measurementRows } from './domain';
import type { MeasurementRow, OperationKey, Suite } from './types';

export interface OperationGuide {
  readonly steps: readonly (readonly [string, string, string])[];
  readonly timing: readonly (readonly [string, string])[];
  readonly behavior: readonly (readonly [string, string])[];
  readonly codeTitle: string;
  readonly codeNote: string;
  readonly code: string;
  readonly source: string;
}
interface DataOperation {
  readonly action: string;
  readonly detail: string;
  readonly input: string;
  readonly behavior: string;
  readonly sql: string;
}

export function operationGuide(
  suite: Suite,
  row: MeasurementRow,
): OperationGuide {
  const allRows = measurementRows(suite, 'first');
  const seedRows = Object.values(suite.dataset.row_counts).reduce(
      (a, b) => a + b,
      0,
    ),
    seedTables = Object.keys(suite.dataset.row_counts).length;
  const batchOf = (op: string) =>
    fmt(allRows.find((item) => item.op === op)!.batch!);
  const runner =
    'https://github.com/branch-bench/BranchBench2-Leaderboard/blob/eec95daee7641da558dd65e34ace3e5e1080117d/leaderboard/run.py';
  const target = `${suite.table}, initially ${plural(suite.dataset.row_counts[suite.table], 'row')}`;
  const prepare = `The dataset is loaded and verified. A chain of ${suite.chain_length} branches already exists before this workload starts.`;
  if (suite.rows.slice(3).some((item) => item.op === row.op)) {
    const operations: Partial<Record<OperationKey, DataOperation>> = {
      read: {
        action: 'Read one existing row',
        detail:
          'Choose an existing primary key, issue one SELECT, and fetch the result. An empty result fails the try.',
        input:
          'One existing primary key, selected with the workload random generator. Repeated keys are allowed.',
        behavior:
          'Reads do not change the branch. The result must contain a row.',
        sql: `SELECT *\nFROM ${suite.table}\nWHERE i_id = :key;`,
      },
      range_read: {
        action: `Read ${suite.range_size} keys in one statement`,
        detail:
          'Choose a contiguous slice of the sorted existing keys. Use its first and last keys as inclusive SQL bounds.',
        input: `${suite.range_size} existing keys per range, or the available key count if smaller. The batch repeats range statements, not point reads.`,
        behavior:
          'Ranges can overlap. Reads leave the branch unchanged. One range read is one timed SQL call.',
        sql: `SELECT *\nFROM ${suite.table}\nWHERE i_id >= :first_key\n  AND i_id <= :last_key;`,
      },
      insert: {
        action: 'Insert one generated row',
        detail:
          'Generate values from the table schema. Allocate the next integer primary key above the current maximum, then issue one INSERT.',
        input:
          'One generated row per statement. Integer primary keys increase above the table maximum to avoid collisions.',
        behavior:
          'Inserted rows stay on this workload branch across tries. The workload seed does not fix generated row values.',
        sql: `INSERT INTO ${suite.table}\n  (i_id, i_im_id, i_name, i_price, i_data)\nVALUES\n  (:new_key, :image_id, :name, :price, :data);`,
      },
      update: {
        action: 'Update one existing row',
        detail:
          'Choose an existing primary key and generate new values for the non-key columns. Issue one UPDATE without changing the primary key.',
        input:
          'One existing primary key per statement. Once a key has changed in this try, later selections can revisit it.',
        behavior:
          'Updates persist across tries on this branch. The seed fixes key choices, not the generated replacement values.',
        sql: `UPDATE ${suite.table}\nSET i_im_id = :image_id, i_name = :name,\n    i_price = :price, i_data = :data\nWHERE i_id = :key;`,
      },
      range_update: {
        action: `Update ${suite.range_size} keys in one statement`,
        detail:
          'Select a slice of the sorted existing keys and generate replacement values. Apply those values to the inclusive range in one UPDATE.',
        input: `${suite.range_size} existing keys per range, or fewer if the table is smaller. Bounds come from key order, not a fixed numeric gap.`,
        behavior:
          'Ranges can overlap and later statements can update the same rows again. Primary keys do not change.',
        sql: `UPDATE ${suite.table}\nSET i_im_id = :image_id, i_name = :name,\n    i_price = :price, i_data = :data\nWHERE i_id >= :first_key\n  AND i_id <= :last_key;`,
      },
    };
    const operation = operations[row.op]!;
    return {
      steps: [
        [
          'Before timing',
          'Create an isolated workload branch',
          `${prepare} Create one child of the chain tip and connect to it.`,
        ],
        [
          'Per try',
          'Reset the workload random generator',
          `Use seed ${suite.seed}, the workload name, and the try index. Clear the list of keys modified in this try.`,
        ],
        [
          'Timed calls',
          operation.action,
          `${operation.detail} Repeat ${fmt(row.batch!)} times, sequentially.`,
        ],
        [
          'After timing',
          'Record the batch and remove the branch',
          `Keep all ${suite.tries} tries on this workload branch. Delete it after the final try. The chain tip stays unchanged.`,
        ],
      ],
      timing: [
        [
          'Included',
          `The sum of ${fmt(row.batch!)} successful SQL-call durations, in seconds. Each call includes the database response.`,
        ],
        [
          'Not included',
          'Provisioning, loading, branch creation, connecting, schema inspection, key selection, row generation, and cleanup.',
        ],
        [
          'Failed try',
          'A failed statement or an unexpected number of timed calls gives a failed batch, not a partial timing.',
        ],
      ],
      behavior: [
        ['Target', target],
        ['Input selection', operation.input],
        [
          'Between tries',
          `The same child branch is reused for all ${suite.tries} tries. It is not reset to the seed after each try.`,
        ],
        ['Expected behavior', operation.behavior],
      ],
      codeTitle: 'Query shape',
      codeNote:
        'Representative SQL. Named parameters stand for selected keys and generated values.',
      code: operation.sql,
      source:
        'https://github.com/branch-bench/BranchBench2/blob/275c459bfe27d88c048dff1240f922731c7cacdd/microbench/operations/crud.py',
    };
  }
  const definitions: Partial<
    Record<
      OperationKey,
      Omit<OperationGuide, 'codeTitle' | 'codeNote' | 'source'>
    >
  > = {
    time_to_first_query: {
      steps: [
        ['Before timing', 'Prepare the parent branch', prepare],
        [
          'One timed span',
          'Create, connect, and query',
          `Create a fresh child of the chain tip, connect to it, then run SELECT * FROM ${suite.table} LIMIT 1.`,
        ],
        [
          'After timing',
          'Remove the child branch',
          `Stop the timer after the query returns. Remove this child and repeat with a new child for each of the ${suite.tries} tries.`,
        ],
      ],
      timing: [
        [
          'Included',
          'One wall-clock span covers branch creation, connection, and the first query response.',
        ],
        [
          'Not included',
          'Database provisioning, loading, the existing branch chain, and child-branch deletion.',
        ],
        [
          'Failed try',
          'If creation, connection, or the query raises an error, the try has no valid duration.',
        ],
      ],
      behavior: [
        ['Target', target],
        [
          'Query selection',
          'The query uses LIMIT 1, not a random primary-key lookup.',
        ],
        [
          'Between tries',
          'Every try gets a fresh child of the same chain tip.',
        ],
        [
          'Interpretation',
          'This measures readiness to answer a query, not branch creation alone.',
        ],
      ],
      code: `start timer\nbranch(child, from_ref=chain_tip)\nconnect(child)\nSELECT * FROM ${suite.table} LIMIT 1;\nstop timer\ndelete(child)  // outside the timer`,
    },
    branch_create: {
      steps: [
        ['Before timing', 'Prepare the branch chain', prepare],
        [
          'Timed call',
          'Create one child from the tip',
          'Time only the branch-creation call. Do not connect to the child or issue a query.',
        ],
        [
          'After timing',
          'Delete the child',
          `Remove the child outside timing. Repeat with a fresh child for each of the ${suite.tries} tries.`,
        ],
      ],
      timing: [
        ['Included', 'One successful branch-creation call per try.'],
        [
          'Not included',
          'Building the parent chain, connecting, querying, and deleting the child.',
        ],
        ['Failed try', 'A failed creation call gives a failed try.'],
      ],
      behavior: [
        [
          'Parent',
          `The tip of a ${suite.chain_length}-branch chain, not an empty database.`,
        ],
        [
          'Child state',
          'The new child branches from the loaded parent state. No data writes occur in this workload.',
        ],
        [
          'Between tries',
          'The parent stays in place. Each try creates and deletes a separate child.',
        ],
        [
          'Interpretation',
          'Use time to first query to measure creation plus connection and query readiness.',
        ],
      ],
      code: `// The chain already exists.\nbranch(child, from_ref=chain_tip)  // timed\ndelete(child)                      // untimed`,
    },
    branch_connect: {
      steps: [
        ['Before timing', 'Prepare existing branches', prepare],
        [
          'Timed calls',
          'Connect to each branch in turn',
          `Cycle through the ${suite.chain_length} existing chain branches for ${batchOf('branch_connect')} connection calls. Do not create any new branch.`,
        ],
        [
          'After timing',
          'Return to the root branch',
          `Sum the successful connection durations. Return to the root outside timing, then repeat for ${suite.tries} tries.`,
        ],
      ],
      timing: [
        [
          'Included',
          `The sum of ${batchOf('branch_connect')} successful branch-connection calls.`,
        ],
        [
          'Not included',
          'Branch creation, SQL queries, and the final return to the root branch.',
        ],
        [
          'Failed try',
          'Any failed connection or missing timed call invalidates the batch.',
        ],
      ],
      behavior: [
        [
          'Targets',
          `Only the ${suite.chain_length} existing chain branches, visited cyclically.`,
        ],
        [
          'Branch changes',
          'This operation switches the active branch. It does not create, delete, read, or write rows.',
        ],
        [
          'Between tries',
          'The chain is reused. Each try begins its cycle at the first chain branch.',
        ],
        [
          'Interpretation',
          'The displayed duration is the batch total, not the latency of one connection.',
        ],
      ],
      code: `repeat ${batchOf('branch_connect')} times:\n  connect(next branch in chain)  // timed\nconnect(root)                   // untimed`,
    },
    load: {
      steps: [
        [
          'Before timing',
          'Provision an empty database',
          'Create the database or service first. Keep its provisioning duration separate.',
        ],
        [
          'One timed span',
          'Load the complete SQL seed',
          `Load ${fmt(seedRows)} initial rows across ${seedTables} tables using the system connector.`,
        ],
        [
          'After timing',
          'Verify the loaded state',
          'Check table row counts and branch inheritance before building the branch chain and starting workload tries.',
        ],
      ],
      timing: [
        ['Included', 'The wall-clock duration of the connector load call.'],
        [
          'Not included',
          'Provisioning, later verification, branch-chain setup, workload trials, and cleanup.',
        ],
        [
          'Failed load',
          'The run cannot enter workload trials with an invalid or incomplete dataset.',
        ],
      ],
      behavior: [
        [
          'Input',
          `${suite.dataset.path}, identified by its SHA-256 checksum in Methodology.`,
        ],
        ['Target', `All ${seedTables} tables, not just ${suite.table}.`],
        [
          'Repeat policy',
          'Load runs once per benchmark run. First try and best repeat do not change this measurement.',
        ],
        [
          'Ranking',
          'The load category uses load time only. Provisioning is excluded.',
        ],
      ],
      code: 'database = provision()   // measured separately\nstart timer\nload(database, sql_seed)\nstop timer\nverify_loaded_rows()     // outside the timer',
    },
    provision: {
      steps: [
        [
          'Before timing',
          'Prepare the system',
          'Check that the local server or hosted integration is available and recover any resources from an interrupted run.',
        ],
        [
          'One timed span',
          'Create the empty database or service',
          'Call the system connector to provision a fresh benchmark database. Stop timing when that call returns.',
        ],
        [
          'After timing',
          'Load and test separately',
          'Measure loading with a separate timer. Then verify the data and execute the workload suite.',
        ],
      ],
      timing: [
        [
          'Included',
          'The wall-clock duration of the connector provisioning call.',
        ],
        [
          'Not included',
          'System preflight, SQL loading, validation, workload trials, and final resource cleanup.',
        ],
        [
          'Failed provisioning',
          'The run has no valid benchmark target and cannot continue to loading.',
        ],
      ],
      behavior: [
        [
          'Target',
          'A new empty database or hosted service, depending on the system connector.',
        ],
        ['Data state', 'The benchmark dataset has not been loaded yet.'],
        [
          'Repeat policy',
          'Provisioning runs once per benchmark run, not once per workload try.',
        ],
        [
          'Ranking',
          'Recorded for context. It never contributes to a score or rank.',
        ],
      ],
      code: 'start timer\ndatabase = provision(benchmark_name)\nstop timer\nload(database, sql_seed)  // measured separately',
    },
  };
  return {
    ...definitions[row.op]!,
    codeTitle: 'Execution sketch',
    codeNote:
      'The operation order used by the runner. Branch and service calls are connector-specific.',
    source: runner,
  };
}
