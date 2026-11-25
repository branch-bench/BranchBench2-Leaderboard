import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

async function useEngineFixture(page: Page) {
  await page.route('**/data.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        (await response.text()) +
        `
      const verbsHost = data.find(row => row.demo && row.hosted === 'no' && row.environment.cpus === 8);
      const timedRuns = Array.from({length: 10}, (_, index) => ({
        status: 'OK', latency: 0.008 + index / 1000, storage_delta: 4096
      }));
      const verbRecord = (system, source, changes = {}) => ({
        ...verbsHost,
        system,
        source,
        version: '1.0',
        tags: ['branching'],
        run_id: 'bb_' + source.replace(/[^a-f0-9]/g, '').padEnd(8, '0').slice(0, 8),
        date: '2026-11-25',
        started: '2026-11-25T10:00:00+00:00',
        scale: 1,
        native_only: false,
        verbs: ['branch', 'commit', 'reset', 'diff', 'merge', 'rebase', 'revert', 'delete'],
        axes: null,
        reps: 10,
        warmup: 3,
        engine_commit: '${'1'.repeat(40)}',
        commit: '${'2'.repeat(40)}',
        points: [],
        ...changes,
      });
      verbs.push(
        verbRecord('Dolt', 'fixtures/dolt-w1.json', {
          points: [
            {id:'branch:scale=1', verb:'branch', status:'ok', latency:{n:10,p50:0.0125}, storage:{n:10,p50:4096}, reps:timedRuns},
            {id:'branch:age=0', verb:'branch', status:'ok', latency:{n:10,p50:0.014}, storage:{n:10,p50:0}, reps:timedRuns},
            {id:'branch:live=1', verb:'branch', status:'ok', latency:{n:10,p50:0.016}, storage:{n:10,p50:8192}, reps:timedRuns},
            {id:'merge:rows=100', verb:'merge', status:'unsupported', unsupported:'merge is unsupported by this implementation'},
          ],
        }),
        verbRecord('Dolt', 'fixtures/dolt-w2.json', {
          run_id: 'bb_00000002', scale: 2, started: '2026-11-25T10:05:00+00:00',
          points: [{id:'branch:scale=2', verb:'branch', status:'ok', latency:{n:10,p50:0.018}, storage:{n:10,p50:4096}, reps:timedRuns}],
        }),
        verbRecord('Doltgres', 'fixtures/doltgres-w1.json', {
          run_id: 'bb_00000003',
          points: [
            {id:'branch:scale=1', verb:'branch', status:'ok', latency:{n:10,p50:0.025}, storage:{n:10,p50:12288}, reps:timedRuns},
            {id:'branch:age=0', verb:'branch', status:'ok', latency:{n:10,p50:0.027}, storage:{n:10,p50:8192}, reps:timedRuns},
            {id:'branch:live=1', verb:'branch', status:'ok', latency:{n:10,p50:0.029}, storage:{n:10,p50:8192}, reps:timedRuns},
          ],
        }),
        verbRecord('Dolt', 'fixtures/dolt-native.json', {
          run_id: 'bb_00000004', native_only: true,
          points: [{id:'branch:live=1', verb:'branch', status:'ok', latency:{n:10,p50:0.011}, storage:{n:10,p50:4096}, reps:timedRuns}],
        }),
        verbRecord('Three-run DB', 'fixtures/three-run.json', {
          run_id: 'bb_00000005', reps: 3,
          points: [{id:'branch:live=1', verb:'branch', status:'ok', latency:{n:3,p50:9}}],
        }),
      );
    `,
    });
  });
}

test.beforeEach(async ({ page }) => {
  await useEngineFixture(page);
});

test('uses one heatmap for every paper operation', async ({ page }) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  await expect(
    view.getByRole('group', { name: 'Branch operations' }),
  ).toHaveCount(0);
  const heatmap = view.getByRole('table', {
    name: 'Branching operation costs',
  });
  await expect(heatmap).toHaveCount(1);
  for (const operation of [
    'branch',
    'commit',
    'reset',
    'diff',
    'merge',
    'rebase',
    'revert',
    'delete',
  ]) {
    await expect(
      heatmap.getByRole('rowgroup', { name: operation }),
    ).toBeVisible();
  }
});

test('shows only the paper branch operations and engine condition grid', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Branching operation costs',
  );
  await expect(page.locator('#page-description')).toHaveText(
    'We measure each operation’s median latency and storage overhead over 10 runs, varying one condition at a time.',
  );
  const heatmap = view.getByRole('table', {
    name: 'Branching operation costs',
  });
  const headers = heatmap.getByRole('columnheader');
  await expect(headers.nth(0)).toHaveAccessibleName('Condition');
  await expect(headers.nth(1)).toHaveAccessibleName(
    /Dolt v1.0, Simulation enabled/,
  );
  await expect(headers.nth(2)).toHaveAccessibleName(/Dolt v1.0, Native only/);
  await expect(headers.nth(3)).toHaveAccessibleName(
    /Doltgres v1.0, Simulation enabled/,
  );
  const branch = heatmap.getByRole('rowgroup', { name: 'branch' });
  await expect(branch).toContainText('data size (warehouses)');
  await expect(branch).toContainText('source commit age (commits behind head)');
  await expect(branch).toContainText('live branches');
  await expect(branch).toContainText('R = 8');
  await expect(branch).toContainText('128');
  await expect(heatmap).toContainText('12.5 ms');
  await expect(heatmap).toContainText('4,096 B');
  await expect(heatmap).toContainText('—');
  await expect(view).not.toContainText(
    /data operations|exec|first query|best repeat|workload breakdown|score/i,
  );
  await expect(view).not.toContainText('Three-run DB');
});

test('opens engine evidence in the same sidebar pattern as Macrobench', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  const table = view.getByRole('table', {
    name: 'Branching operation costs',
  });
  const cell = table.getByRole('button', {
    name: /Dolt, branch, data size \(warehouses\): R = 1/i,
  });
  await cell.click();
  const sidebar = page.locator('.pair.ev.micro-evidence');
  await expect(sidebar).toHaveCSS('position', 'fixed');
  await expect(sidebar.getByRole('heading', { name: 'Dolt' })).toBeFocused();
  await expect(sidebar).toContainText('12.5ms');
  await expect(sidebar).toContainText('Median of 10 timed runs.');
  await expect(sidebar).toContainText('Median storage overhead4,096 B');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await sidebar.getByText('Timed runs (10)').click();
  await expect(
    sidebar.getByRole('table', { name: 'Timed runs' }).getByRole('row'),
  ).toHaveCount(11);
  await expect(
    sidebar.getByRole('link', { name: /Raw record JSON/ }),
  ).toHaveAttribute('href', 'fixtures/dolt-w1.json');
  await page.keyboard.press('Escape');
  await expect(sidebar).toHaveCount(0);
  await expect(cell).toBeFocused();
});

test('keeps unsupported and missing operations explicit on phones', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  const heatmap = view.getByRole('table', {
    name: 'Branching operation costs',
  });
  const merge = heatmap.getByRole('rowgroup', { name: 'merge' });
  const unsupported = merge.getByRole('button', {
    name: /Unsupported.*Dolt, merge, rows changed per side: 100/i,
  });
  await expect(unsupported).toContainText('Unsupported');
  await unsupported.click();
  await expect(page.locator('.micro-evidence')).toContainText(
    'merge is unsupported by this implementation',
  );
  await page.keyboard.press('Escape');
  await expect(heatmap.getByRole('rowgroup', { name: 'reset' })).toContainText(
    '—',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(heatmap.getByRole('rowgroup', { name: 'delete' })).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).include('#micro-view').analyze())
      .violations,
  ).toEqual([]);
});

test('links the paper measurement rule to the methodology page', async ({
  page,
}) => {
  await page.goto('/#microbench');
  await page
    .locator('#micro-view')
    .getByRole('link', { name: 'Methodology' })
    .click();
  const methodology = page.locator('#micro-methodology');
  await expect(methodology).toContainText(
    'Each operation reports median latency and storage overhead over 10 runs.',
  );
  await expect(methodology).toContainText(
    'branch, commit, reset, diff, merge, rebase, revert, delete',
  );
  await expect(methodology).not.toContainText(/data operations|exec/i);
});
