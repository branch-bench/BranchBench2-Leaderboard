import {
  L,
  C,
  D,
  R,
  T,
  H,
  Q,
  W,
  run,
  type SceneSpec,
} from '../../components/scene';
import { fmt } from '../../domain/format';
import type { OperationKey, Suite } from './types';

export function operationScenes(suite: Suite): Record<OperationKey, SceneSpec> {
  const batchOf = (op: string) =>
    fmt(suite.rows.find((row) => row.op === op)!.batch);
  const seedRows = Object.values(suite.dataset.row_counts).reduce(
      (a, b) => a + b,
      0,
    ),
    seedTables = Object.keys(suite.dataset.row_counts).length;
  const seeded = (lane: string) => [
    L(lane, 0.04, 0.12, 0, 0.15),
    ...run(lane, [
      [0.12, 0.15],
      [0.24, 0.4],
    ]),
  ];
  const CHAIN_LANES: SceneSpec['lanes'] = [
    ['main', 'main', 'seeded', 'main'],
    ['b1', 'branch 1', 'chain', 'b'],
    ['b2', 'branch 2', 'chain', 'b'],
    ['b3', 'branch 3', 'chain tip', 'b'],
  ];
  const chain = () => [
    ...seeded('main'),
    C('main', 0.24, 'b1', 0.36, 0.45, 0.75),
    H('b1', 0.36, 0.75),
    C('b1', 0.36, 'b2', 0.48, 0.75, 1.05),
    H('b2', 0.48, 1.05),
    C('b2', 0.48, 'b3', 0.6, 1.05, 1.35),
    H('b3', 0.6, 1.35),
  ];
  const dataScene = (
    op: string,
    lane: string,
    name: string,
    color: string,
    mark: ReturnType<typeof W>,
    text: string,
  ): SceneSpec => ({
    lanes: [
      ['main', 'main', 'seeded', 'main'],
      [lane, name, 'own child branch', color],
    ],
    items: [
      ...seeded('main'),
      C('main', 0.24, lane, 0.4, 0.6, 1.0),
      H(lane, 0.4, 1.0),
      mark,
      T(lane, 0.96, 1.7, text, true, 'right'),
      T(
        lane,
        0.96,
        2.4,
        `${batchOf(op)} per batch, ${suite.tries} tries`,
        false,
        'right',
      ),
    ],
  });
  const OP_SCENES: Record<OperationKey, SceneSpec> = {
    time_to_first_query: {
      lanes: [
        ['main', 'main', 'seeded', 'main'],
        ['child', 'child', 'new branch', 'a'],
      ],
      items: [
        ...seeded('main'),
        R('main', 'main', [[0.4, 0.24]]),
        C('main', 0.24, 'child', 0.42, 1.0, 1.4),
        H('child', 0.42, 1.4),
        R('child', 'child', [[1.4, 0.42]]),
        Q('child', 0.42, 2.4),
        T('main', 0.96, 1.5, 'create a branch from the tip', false, 'right'),
        T('child', 0.96, 2.4, 'connect, then read 1 row', true, 'right'),
        T(
          'child',
          0.96,
          3.2,
          'one timer spans all three steps',
          false,
          'right',
        ),
      ],
    },
    branch_create: {
      lanes: [...CHAIN_LANES, ['new', 'child', 'timed', 'a']],
      items: [
        ...chain(),
        T(
          'b1',
          0.96,
          1.4,
          'the chain exists before timing starts',
          true,
          'right',
        ),
        C('b3', 0.6, 'new', 0.74, 2.0, 2.5),
        H('new', 0.74, 2.5),
        R('child', 'new', [[2.5, 0.74]]),
        T(
          'new',
          0.96,
          2.7,
          'create one child from the chain tip',
          true,
          'right',
        ),
      ],
    },
    branch_connect: {
      lanes: CHAIN_LANES,
      items: [
        ...chain(),
        R('session', 'main', [
          [1.6, 0.24],
          [2.1, 0.36, 'b1'],
          [2.6, 0.48, 'b2'],
          [3.1, 0.6, 'b3'],
          [3.6, 0.24, 'main'],
        ]),
        T('main', 0.96, 1.7, 'connect to each branch in turn', false, 'right'),
        T(
          'b3',
          0.96,
          3.2,
          `${batchOf('branch_connect')} connections per batch, no new branches`,
          false,
          'right',
        ),
      ],
    },
    read: dataScene(
      'read',
      'rb',
      'read branch',
      'b',
      Q('rb', 0.4, 1.6),
      'look up 1 row by its primary key',
    ),
    range_read: dataScene(
      'range_read',
      'rb',
      'read branch',
      'b',
      Q('rb', 0.4, 1.6, 3),
      `read ${suite.range_size} consecutive keys in one statement`,
    ),
    insert: dataScene(
      'insert',
      'wb',
      'write branch',
      'a',
      W('wb', 0.4, 1.6),
      'insert 1 new row with a unique key',
    ),
    update: dataScene(
      'update',
      'wb',
      'write branch',
      'a',
      W('wb', 0.4, 1.6),
      'update 1 row by its primary key',
    ),
    range_update: dataScene(
      'range_update',
      'wb',
      'write branch',
      'a',
      W('wb', 0.4, 1.6, 3),
      `update ${suite.range_size} consecutive keys in one statement`,
    ),
    load: {
      lanes: [['db', 'database', 'new', 'main']],
      items: [
        H('db', 0.08, 0.2),
        T('db', 0.08, 0.5, 'empty', true),
        L('db', 0.08, 0.62, 0.7, 2.3),
        W('db', 0.2, 1.0),
        W('db', 0.32, 1.4),
        W('db', 0.44, 1.8),
        D('db', 0.62, 2.4),
        R('main', 'db', [[2.5, 0.62]]),
        T(
          'db',
          0.96,
          2.6,
          `load ${fmt(seedRows)} rows into ${seedTables} tables, timed once`,
          true,
          'right',
        ),
      ],
    },
    provision: {
      lanes: [['db', 'database', 'new', 'main']],
      items: [
        H('db', 0.2, 0.8),
        R('database', 'db', [[1.0, 0.2]]),
        T(
          'db',
          0.96,
          1.4,
          'create the empty database or service',
          true,
          'right',
        ),
        T('db', 0.96, 2.2, 'recorded separately, never ranked', false, 'right'),
      ],
    },
  };

  return OP_SCENES;
}
