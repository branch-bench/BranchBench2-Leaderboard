import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('lists exactly the v2 operations without inventing measurements from connector results', async ({
  page,
}) => {
  await page.goto('/#microbench?sort=branch&try=best');
  const view = page.locator('#micro-view');
  await expect(
    view.getByRole('group', { name: 'Branch operations' }).getByRole('button'),
  ).toHaveText([
    'branch',
    'commit',
    'reset',
    'diff',
    'merge',
    'rebase',
    'revert',
    'delete',
  ]);
  await expect(
    view.getByRole('heading', { name: 'Data operations', exact: true }),
  ).toBeVisible();
  const data = view.getByRole('region', { name: 'Data operation results' });
  await expect(
    view
      .getByRole('rowgroup', { name: 'Data operations', exact: true })
      .locator('th[scope=row]'),
  ).toHaveText([
    'SELECT (point) · 1,000 calls',
    'SELECT (range) · 200 calls',
    'INSERT · 1,000 calls',
    'UPDATE (point) · 1,000 calls',
    'UPDATE (range) · 200 calls',
  ]);
  await expect(data.getByRole('figure')).toHaveCount(5);
  await expect(view.getByRole('table')).toHaveCount(1);
  await expect(data.getByRole('listitem').first()).toContainText('ms');
  await expect(view).toContainText('exec');
  await expect(
    view.getByRole('table', { name: 'Median latency heatmap' }),
  ).toContainText('41 ms');
  await expect(view).not.toContainText('illustrative');
  const branchCell = view.getByRole('button', { name: /^Dolt, branch,/ });
  await branchCell.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading')).toHaveText('Dolt · branch');
  await expect(
    dialog.getByRole('table', { name: 'Timed repetitions' }).getByRole('row'),
  ).toHaveCount(4);
  await expect(
    dialog.getByRole('link', { name: /Raw record JSON/ }),
  ).toHaveAttribute('href', 'demo/dolt_mysql-8-micro.json');
  await page.keyboard.press('Escape');
  await expect(branchCell).toBeFocused();
  const sqlCell = view.getByRole('button', {
    name: /^Dolt, exec, SELECT \(point\)/,
  });
  await sqlCell.click();
  await expect(
    dialog.getByRole('columnheader', { name: 'Batch total' }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Close details' }).click();
  await expect(view).not.toContainText(
    /first query|reads & writes|score|workload breakdown/i,
  );
  await expect(
    view.getByRole('heading', { name: 'Median latency heatmap' }),
  ).toBeVisible();
  await expect(
    view.getByRole('heading', { name: 'Median latency bar chart' }),
  ).toBeVisible();
  await view.getByRole('button', { name: 'commit', exact: true }).click();
  const matrix = view.getByRole('table', { name: 'Median latency heatmap' });
  await expect(
    matrix
      .getByRole('rowgroup', { name: 'Branch operations', exact: true })
      .locator('th[scope=row]'),
  ).toHaveText([
    'branch',
    'commit',
    'reset',
    'diff',
    'merge',
    'rebase',
    'revert',
    'delete',
  ]);
  await expect(matrix.getByRole('columnheader').first()).toHaveText(
    'Operation',
  );
  await expect(
    matrix.getByRole('columnheader', {
      name: 'Dolt',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    matrix.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: 'branch', exact: true }),
    }),
  ).toContainText('41 ms');
  await expect(
    matrix.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: 'commit', exact: true }),
    }),
  ).toContainText('—');
  await view.getByRole('link', { name: 'Microbenchmark methodology' }).click();
  await expect(page.locator('#micro-methodology')).toContainText(
    'Median latency',
  );
  await expect(page.locator('#micro-methodology')).not.toContainText(
    /first query|score/i,
  );
});

test('shows only the selected branch operation and keeps zero, unsupported and missing measurements distinct', async ({
  page,
}) => {
  await page.route('**/data.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        (await response.text()) +
        `
      const hostExample = data.find(row => row.demo && row.environment.cpus === 8);
      const example = { ...hostExample, system: 'Paper DB', scale: 1,
        native_only: false, source: 'paper/verbs/fixture.json',
        points: [
          {id:'control', status:'ok', latency:{p50:999}},
          {id:'branch:live=8', verb:'branch', status:'ok', latency:{p50:0.0125}, storage:{p50:0}},
          {id:'branch:age=2', verb:'branch', status:'ok', latency:{p50:0.020}},
          {id:'delete:parallel=4', verb:'delete', status:'ok', latency:{p50:0.2}, storage:{p50:-4096}},
          {id:'merge:rows=100', verb:'merge', status:'unsupported'},
        ]};
      delete example.tags;
      verbs.push(example);
    `,
    });
  });
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  await expect(
    view.getByRole('table', { name: 'Median latency heatmap' }),
  ).toContainText('Live branches: 8');
  await expect(
    view.getByRole('table', { name: 'Median latency heatmap' }),
  ).toContainText('12.5 ms');
  await expect(
    view.getByRole('listitem').filter({ hasText: 'Paper DB' }),
  ).toHaveCount(2);
  await expect(
    view.getByRole('listitem').filter({ hasText: 'Paper DB' }).first(),
  ).toContainText('12.5 ms');
  await expect(
    view.getByRole('table', { name: 'Median latency heatmap' }),
  ).toContainText('0 bytes');
  await expect(
    view.getByRole('table', { name: 'Median latency heatmap' }),
  ).toContainText('—');
  await expect(
    view.getByRole('table', { name: 'Median latency heatmap' }),
  ).not.toContainText(/control|first query/i);
  await expect(
    view.getByRole('columnheader', { name: 'Paper DB' }),
  ).toBeVisible();
  await view.getByRole('button', { name: 'delete', exact: true }).click();
  await expect(page).toHaveURL(/operation=delete/);
  await page.reload();
  await expect(
    view.getByRole('table', { name: 'Median latency heatmap' }),
  ).toContainText('-4,096 bytes');
  await view.getByRole('button', { name: 'merge', exact: true }).click();
  await expect(
    view.getByRole('table', { name: 'Median latency heatmap' }),
  ).toContainText('Unsupported');
  await view.getByRole('button', { name: 'reset', exact: true }).click();
  await expect(view.getByRole('status')).toContainText(
    'No recorded measurements',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    view.getByRole('button', { name: 'revert', exact: true }),
  ).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).include('#micro-view').analyze())
      .violations,
  ).toEqual([]);
});
