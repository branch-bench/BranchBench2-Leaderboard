import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { installVerbFixture } from '../../../browser-fixtures';

test.beforeEach(async ({ page }) => {
  await installVerbFixture(page);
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
    'We measure each operation’s median latency and storage overhead over repeated timed runs, varying one condition at a time.',
  );
  const heatmap = view.getByRole('table', {
    name: 'Branching operation costs',
  });
  const headers = heatmap.getByRole('columnheader');
  await expect(
    headers
      .filter({ hasText: '10 timed repetitions after 3 warm-ups' })
      .first(),
  ).toBeVisible();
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
  await expect(branch).toContainText('W = 8');
  await expect(branch).toContainText('128');
  // Non-paper delete:live axis is excluded from the heatmap.
  await expect(
    heatmap.getByRole('rowgroup', { name: 'delete' }),
  ).not.toContainText('live branches');
  await expect(heatmap).toContainText('12.5 ms');
  await expect(heatmap).toContainText('+4 KB');
  await expect(heatmap).toContainText('—');
  await expect(heatmap).not.toContainText(
    /data operations|exec|first query|best repeat|workload breakdown|score/i,
  );
  await expect(view).not.toContainText(
    /microbench\.verbs|delete:parallel|delete:live/,
  );
  // Figures 3 and 4 stay locked to Median and render beside/below the branch heatmap.
  await expect(view.locator('#micro-figure-3')).toContainText(
    'Figure 3: Median latency vs. storage overhead',
  );
  await expect(view.locator('#micro-figure-4')).toContainText(
    'Figure 4: Concurrent branch deletion',
  );
  await expect(view.locator('#micro-figure-4')).toContainText(
    'one client each (W = 1, 100 rows and one commit per branch)',
  );
});

test('keeps records with other sampling in their own columns with their real counts', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const heatmap = page.locator('#micro-view').getByRole('table', {
    name: 'Branching operation costs',
  });
  await expect(
    heatmap.getByRole('columnheader', { name: /Three-run DB/ }),
  ).toBeVisible();
  const three = heatmap.getByRole('button', {
    name: /Three-run DB, branch, live branches: 1/,
  });
  await expect(three).toContainText('9 s');
  await three.click();
  const sidebar = page.locator('.pair.ev.micro-evidence');
  await expect(sidebar).toContainText(
    'Median of 3 timed runs after 3 warm-up runs.',
  );
  await expect(sidebar).toContainText('Mean latencyNot recorded');
  await expect(sidebar).toContainText(
    'This record keeps the summary of 3 timed runs and no individual latencies.',
  );
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
  // A mean is never derived from the recorded percentiles.
  await page.getByRole('button', { name: 'Mean', exact: true }).click();
  await expect(three).toContainText('No mean recorded');
  await expect(three).not.toContainText('9 s');
  // The open sidebar says the same, and a timed point is not shown as failed.
  await expect(sidebar.locator('.reading')).toContainText('No mean recorded');
  await expect(sidebar.locator('.reading')).toContainText(
    'This record keeps no individual latencies, so it has no mean to show here.',
  );
  await expect(sidebar.locator('.reading .status-chip')).toHaveCount(0);
  await expect(sidebar).toContainText('Median latency9 s');
});

test('does not shade a native-only or different-protocol result against 10-rep simulation timings', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const branch = page.getByRole('rowgroup', { name: 'branch', exact: true });
  const live = branch.getByRole('row').filter({
    has: page.getByRole('button', {
      name: /Nine-run DB, branch, live branches: 1/,
    }),
  });
  await expect(live.locator('td').nth(0)).toHaveClass(/\bh5\b/);
  await expect(live.locator('td').nth(1).getByRole('button')).toBeVisible();
  await expect(live.locator('td').nth(1)).not.toHaveClass(/\bh[1-5]\b/);
  // Nine-run DB (9 reps) and Three-run DB (3 reps) are in their own protocol groups: no heat class.
  await expect(live.locator('td').nth(3)).not.toHaveClass(/\bh[1-5]\b/);
  await expect(live.locator('td').nth(4)).not.toHaveClass(/\bh[1-5]\b/);
});

test('switches every latency between the median and the mean of the same timed runs', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  const selector = view.getByRole('group', { name: 'Latency statistic' });
  await expect(
    selector.getByRole('button', { name: 'Median', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  const heatmap = view.getByRole('table', {
    name: 'Branching operation costs',
  });
  const skewed = heatmap.getByRole('button', {
    name: /Dolt, commit, rows changed: 1\./,
  });
  await expect(skewed).toContainText('10 ms');
  await skewed.click();
  const sidebar = page.locator('.pair.ev.micro-evidence');
  await expect(sidebar.locator('.reading')).toContainText('10ms');
  await expect(sidebar.locator('.reading')).toContainText(
    'Median of 10 timed runs after 3 warm-up runs.',
  );
  await selector.getByRole('button', { name: 'Mean', exact: true }).click();
  // The cell, its place in the ranking and the open sidebar change together.
  await expect(skewed).toContainText('20 ms');
  await expect(sidebar.locator('.reading')).toContainText('20ms');
  await expect(sidebar.locator('.reading')).toContainText(
    'Mean of 10 timed runs after 3 warm-up runs.',
  );
  await expect(sidebar).toContainText('Median latency10 ms');
  await expect(sidebar).toContainText('Mean latency20 ms');
  await expect(view.locator('.table-caption').first()).toContainText(
    'Each cell shows mean latency and signed median storage overhead from one run.',
  );
});

test('states samples, warm-ups, failures, the timer and storage for a branch cell', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const heatmap = page.locator('#micro-view').getByRole('table', {
    name: 'Branching operation costs',
  });
  const sidebar = page.locator('.pair.ev.micro-evidence');
  // Ten timed runs: the measurement note, and no distribution.
  await heatmap
    .getByRole('button', { name: /Dolt, commit, rows changed: 1\./ })
    .click();
  await expect(sidebar).toContainText('Timed runs10');
  await expect(sidebar).toContainText('Warm-up runs3');
  await expect(sidebar).toContainText('Failed runs0');
  await expect(sidebar).toContainText(
    'The timer covers one commit call through the common API',
  );
  await expect(sidebar).toContainText('This cell has 10 timed runs.');
  await expect(sidebar).toContainText(
    'A distribution is plotted only from 101 or more raw timed samples',
  );
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
  // Storage that was not measured is not a zero.
  await expect(sidebar).toContainText('Median storage overheadNot measured');
  await expect(sidebar).not.toContainText('Storage scope');
  await page.keyboard.press('Escape');
  // A measured zero is a measurement.
  await heatmap
    .getByRole('button', {
      name: /Dolt, branch, source commit age \(commits behind head\): 0\./,
    })
    .click();
  await expect(sidebar).toContainText('Median storage overhead0 B');
  await expect(sidebar).toContainText(
    'Storage scopeThe database’s storage, read before and after each timed run, outside the timer. 10 readings.',
  );
  await expect(sidebar).toContainText('Execution modeSimulation enabled');
  await page.keyboard.press('Escape');
  // Nine timed runs get the same note as ten.
  await heatmap
    .getByRole('button', { name: /Nine-run DB, branch, live branches: 1/ })
    .click();
  await expect(sidebar).toContainText('This cell has 9 timed runs.');
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
});

test('counts one concurrent-delete batch as one latency sample', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const heatmap = page.locator('#micro-view').getByRole('table', {
    name: 'Branching operation costs',
  });
  await expect(heatmap.getByRole('rowgroup', { name: 'delete' })).toContainText(
    'The time is the whole batch’s wall-clock time',
  );
  await heatmap
    .getByRole('button', { name: /Dolt, delete, branches deleted at once: 8/ })
    .click();
  const sidebar = page.locator('.pair.ev.micro-evidence');
  await expect(sidebar).toContainText('Median of 10 timed batches');
  await expect(sidebar).toContainText('Timed batches10');
  await expect(sidebar).toContainText('Clients8, one per branch');
  await expect(sidebar).toContainText('One batch is one latency sample.');
  await expect(sidebar).toContainText('Median storage overhead−8 KB');
  await expect(sidebar).toContainText('Batch measurement');
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
});

test('shows the data operations with a distribution from 101 raw samples only', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  const table = view.getByRole('table', {
    name: 'Point and range data operations',
  });
  for (const operation of [
    'Point read',
    'Range read',
    'Point update',
    'Range update',
  ])
    await expect(
      table.getByRole('rowgroup', { name: operation }),
    ).toBeVisible();
  const sidebar = page.locator('.pair.ev.micro-evidence');
  const cell = (operation: string, clients: string) =>
    table.getByRole('button', {
      name: new RegExp(`Dolt, ${operation}, ${clients}\\.`),
    });
  // Columns with different workloads say so, and each head states its own.
  await expect(view.locator('#data-operations')).toContainText(
    'The columns ran different workloads.',
  );
  await expect(
    table.getByRole('columnheader', { name: /Doltgres/ }),
  ).toContainText('50 calls per client, range 10');
  // 101 identical samples draw one step with one latency label.
  await table
    .getByRole('button', { name: /Doltgres, Point read, 1 client\./ })
    .click();
  await expect(
    sidebar.getByRole('img', {
      name: /Empirical cumulative distribution of 101 timed latency samples, from 3 ms to 3 ms/,
    }),
  ).toBeVisible();
  await expect(sidebar.locator('.ecdf text.ecdf-tick')).toHaveCount(4);
  await page.keyboard.press('Escape');
  // 100 samples: the note. A measured zero is shown as 0 B.
  await cell('Point read', '1 client').click();
  await expect(sidebar).toContainText('Timed calls, successful100');
  await expect(sidebar).toContainText('Warm-up calls20');
  await expect(sidebar).toContainText('Failed calls0');
  await expect(sidebar).toContainText('The timer covers one call');
  await expect(sidebar).toContainText('This cell has 100 timed calls.');
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
  await expect(sidebar).toContainText('Median storage overhead per call0 B');
  await expect(
    sidebar.getByRole('link', { name: /Raw record JSON/ }),
  ).toHaveAttribute('href', 'test-fixtures/dolt-dataops-8.json');
  await page.keyboard.press('Escape');
  await expect(cell('Point read', '1 client')).toBeFocused();
  // 101 samples: the empirical distribution.
  await cell('Range read', '1 client').click();
  await expect(
    sidebar.getByRole('img', {
      name: /Empirical cumulative distribution of 101 timed latency samples/,
    }),
  ).toBeVisible();
  await expect(sidebar).not.toContainText('A distribution is plotted only');
  await expect(sidebar).toContainText('The timer covers one call');
  await page.keyboard.press('Escape');
  // Incompatible workloads (range 100 vs range 10) never share a heat scale.
  const rangeOneRow = table
    .getByRole('rowgroup', { name: 'Range read' })
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: '1 client' }) });
  await expect(rangeOneRow.locator('td').nth(0)).not.toHaveClass(/\bh[1-5]\b/);
  await expect(rangeOneRow.locator('td').nth(1)).not.toHaveClass(/\bh[1-5]\b/);
  // Several clients: partial failures keep throughput visible alongside the failure note.
  const partialCell = cell('Range read', '4 clients');
  await expect(partialCell).toContainText(/ops\/s/);
  await expect(partialCell).toContainText('4 failed');
  await partialCell.click();
  await expect(sidebar).toContainText('Failed calls4');
  await expect(sidebar).toContainText(
    'Median storage overhead per callNot measured',
  );
  await expect(sidebar).toContainText(
    'With several clients, storage overhead cannot be attributed to one call.',
  );
  await expect(sidebar).toContainText(
    'successful calls per wall-clock second of the timed interval',
  );
  await expect(sidebar).toContainText(
    'Execution modeNot applicable (SQL-only calls; branch operations are not issued)',
  );
  await expect(sidebar).not.toContainText('Summed call latency');
  await page.keyboard.press('Escape');
  // Zero-success point renders ✗ Failed with na styling and full counts in the drawer.
  const zeroFailBtn = table.getByRole('button', {
    name: /Doltgres, Range update, 4 clients\./,
  });
  await expect(zeroFailBtn.locator('..')).toHaveClass(/\bna\b/);
  await expect(zeroFailBtn.locator('..')).not.toHaveClass(/\bh[1-5]\b/);
  await expect(zeroFailBtn).toContainText('✗');
  await expect(zeroFailBtn).toContainText('Failed');
  await expect(zeroFailBtn).not.toContainText(/ops\/s|ms/);
  await zeroFailBtn.click();
  await expect(sidebar.locator('.reading')).toContainText('✗');
  await expect(sidebar.locator('.reading')).toContainText('Failed');
  await expect(sidebar).toContainText('Timed calls, successful0');
  await expect(sidebar).toContainText('Failed calls200 of 200 intended');
  await page.keyboard.press('Escape');
  // One slow call moves the mean and leaves the median.
  const skewed = cell('Point update', '1 client');
  await expect(skewed).toContainText('2.25 ms');
  await page.getByRole('button', { name: 'Mean', exact: true }).click();
  await expect(skewed).toContainText('4.223 ms');
  expect(
    (await new AxeBuilder({ page }).include('#data-operations').analyze())
      .violations,
  ).toEqual([]);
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
    name: /Dolt, branch, data size \(warehouses\): W = 1/i,
  });
  await cell.click();
  const sidebar = page.locator('.pair.ev.micro-evidence');
  await expect(sidebar).toHaveCSS('position', 'fixed');
  await expect(sidebar.getByRole('heading', { name: 'Dolt' })).toBeFocused();
  await expect(sidebar).toContainText('12.5ms');
  await expect(sidebar).toContainText(
    'Median of 10 timed runs after 3 warm-up runs.',
  );
  await expect(sidebar).toContainText('Latency of one call from one client.');
  await expect(sidebar).toContainText('Median storage overhead+4 KB');
  await expect(sidebar).toContainText('Timed runs10');
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  await sidebar.getByText('Timed runs (10)').click();
  await expect(
    sidebar.getByRole('table', { name: 'Timed runs' }).getByRole('row'),
  ).toHaveCount(11);
  await expect(
    sidebar.getByRole('link', { name: /Raw record JSON/ }),
  ).toHaveAttribute('href', 'test-fixtures/dolt-w1-8.json');
  await page.keyboard.press('Escape');
  await expect(sidebar).toHaveCount(0);
  await expect(cell).toBeFocused();
});

test('filters heatmap rows by operation and condition, bookmarks view state in URL hash, and supports Figure 3 shared Y-axis and roving keyboard tooltips', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  const heatmap = view.getByRole('table', {
    name: 'Branching operation costs',
  });
  const opSelect = view.getByLabel('Operation', { exact: true });
  const conditionSelect = view.getByLabel('Condition', { exact: true });
  await opSelect.selectOption('branch');
  await expect(heatmap.getByRole('rowgroup', { name: 'branch' })).toBeVisible();
  await expect(heatmap.getByRole('rowgroup', { name: 'commit' })).toHaveCount(
    0,
  );
  await conditionSelect.selectOption('age');
  await expect(heatmap).toContainText('source commit age');
  await expect(heatmap).not.toContainText('live branches');
  await view.getByRole('button', { name: 'Mean', exact: true }).click();
  await expect(page).toHaveURL(/#microbench\?.*stat=mean/);
  await expect(page).toHaveURL(/op=branch/);
  await expect(page).toHaveURL(/cond=age/);

  // Reloading preserves the URL-synced microbenchmark controls.
  await page.reload();
  await expect(
    view.getByRole('button', { name: 'Mean', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(opSelect).toHaveValue('branch');
  await expect(conditionSelect).toHaveValue('age');
  await expect(heatmap.getByRole('rowgroup', { name: 'commit' })).toHaveCount(
    0,
  );

  // Direct bookmarked URL restores stat, operation, and condition cleanly.
  await page.goto('/#microbench?stat=mean&op=branch&cond=age');
  await expect(opSelect).toHaveValue('branch');
  await expect(conditionSelect).toHaveValue('age');
  await view.getByRole('button', { name: 'Reset rows' }).click();
  await expect(heatmap.getByRole('rowgroup', { name: 'commit' })).toBeVisible();

  // Figure 3 highlighted 6-panel view shares ONE latency Y-axis across panels (a) and (b).
  const fig3 = view.locator('#micro-figure-3');
  const panelSvgs = fig3.locator('svg.micro-fig-svg');
  const ticksOf = (index: number) =>
    panelSvgs
      .nth(index)
      .locator('text.micro-fig-tick[x="55"]')
      .allTextContents();
  const panelATicks = await ticksOf(0);
  const panelBTicks = await ticksOf(1);
  expect(panelATicks).toEqual(panelBTicks);
  expect(panelATicks).toContain('1 s');

  // Roving tabindex: only one marker per SVG panel has tabindex=0; ArrowRight steps focus and updates tooltip.
  const firstSvg = panelSvgs.first();
  await expect(firstSvg.locator('.micro-fig-marker[tabindex="0"]')).toHaveCount(
    1,
  );
  const markers = firstSvg.locator('.micro-fig-marker');
  const firstLabel = await markers.nth(0).getAttribute('aria-label');
  const secondLabel = await markers.nth(1).getAttribute('aria-label');
  expect(firstLabel).not.toEqual(secondLabel);
  await markers.nth(0).focus();
  const tip = page.getByRole('tooltip');
  await expect(tip).toBeVisible();
  await expect(tip).toContainText(/storage overhead/i);
  const firstTipText = await tip.textContent();
  await page.keyboard.press('ArrowRight');
  await expect(markers.nth(1)).toBeFocused();
  await expect(markers.nth(1)).toHaveAttribute('tabindex', '0');
  await expect(markers.nth(0)).toHaveAttribute('tabindex', '-1');
  await expect(tip).not.toHaveText(firstTipText ?? '');
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);

  // Single-pair Figure 3 view switches to its own tight latency axis and persists in URL hash.
  const panelSelect = fig3.getByLabel('Panel view', { exact: true });
  await panelSelect.selectOption('branch:live');
  await expect(page).toHaveURL(/fig3=branch%3Alive/);
  await expect(panelSvgs).toHaveCount(1);
  expect(await ticksOf(0)).not.toContain('1 s');
});

test('keeps unsupported, timed-out, and missing operations explicit with ✗ marks on phones', async ({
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
  // Even with leftover reps/latency on the raw point, an unsupported cell stays na with zero timing or heat color.
  await expect(unsupported.locator('..')).toHaveClass(/\bna\b/);
  await expect(unsupported.locator('..')).not.toHaveClass(/\bh[1-5]\b/);
  await expect(unsupported).toContainText('✗');
  await expect(unsupported).toContainText('Unsupported');
  await expect(unsupported).not.toContainText('4 ms');
  await expect(unsupported).not.toContainText('+4 KB');
  await unsupported.click();
  const sidebar = page.locator('.micro-evidence');
  await expect(sidebar.locator('.reading')).toContainText('✗');
  await expect(sidebar).toContainText(
    'merge is unsupported by this implementation',
  );
  await page.keyboard.press('Escape');

  const rebase = heatmap.getByRole('rowgroup', { name: 'rebase' });
  const timedOut = rebase.getByRole('button', {
    name: /Timed out.*Dolt, rebase, commits on the branch: 128/i,
  });
  await expect(timedOut).toContainText('✗');
  await expect(timedOut).toContainText('Timed out');
  await timedOut.click();
  await expect(sidebar.locator('.reading')).toContainText('✗');
  await expect(sidebar.locator('.reading')).toContainText('Timed out');
  await expect(sidebar).toContainText(
    'Rebase exceeded its 120-second deadline.',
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
    'The heatmap defaults to median latency. Mean uses the same successful timed repetitions from one record.',
  );
  await expect(methodology).toContainText(
    'Storage overhead stays the signed median. The default is 3 untimed warm-ups and 10 timed repetitions.',
  );
  await expect(methodology).toContainText('Execution mode');
  await expect(methodology).toContainText(
    'branch, commit, reset, diff, merge, rebase, revert, delete',
  );
  await expect(methodology).toContainText('c8i.4xlarge');
  await expect(methodology).toContainText(
    'Neon ran as a hosted service in us-east-1',
  );
  await expect(methodology).not.toContainText(
    /data operations|\bexec\b|delete:parallel|delete:live|\bcontrol\b|microbench\.verbs/i,
  );
  const extension = page.locator('#dataops-methodology');
  await expect(extension).toContainText('An extension lane.');
  await expect(extension).toContainText(
    'Median (default) or mean latency of the successful timed calls from one client.',
  );
  await expect(extension).toContainText(
    'Successful calls divided by the wall-clock seconds of the timed interval',
  );
});
