import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator } from '@playwright/test';
import { installVerbFixture } from '../../../browser-fixtures';

const settle = (locator: Locator) =>
  locator.evaluate(async (element) => {
    await Promise.allSettled(
      element
        .getAnimations({ subtree: true })
        .filter((animation) => animation.timeline instanceof DocumentTimeline)
        .map((animation) => animation.finished),
    );
  });

test.beforeEach(async ({ page }) => {
  await installVerbFixture(page);
});

test('Overview keeps the summary comparison compact when systems lack matching samples and updates with Mean', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const summary = page.locator('#micro-overview .summary-view');
  await expect(
    summary.getByRole('heading', { name: 'Branch creation vs. point reads' }),
  ).toBeVisible();
  await expect(summary.getByRole('status')).toContainText(
    'At least two databases need both measurements',
  );
  await expect(summary.locator('.summary-plot')).toHaveCount(0);
  await expect(summary.locator('table')).toBeHidden();
  await summary
    .getByText('See available measurements', { exact: true })
    .click();
  await expect(summary.locator('caption')).toHaveText(
    'Median latency per call (ms)',
  );
  await expect(summary.getByRole('table')).toContainText(
    'Not measured at this setting',
  );
  await page
    .locator('#micro-view')
    .getByRole('group', { name: 'Latency statistic' })
    .getByRole('button', { name: 'Mean', exact: true })
    .click();
  await expect(summary.locator('caption')).toHaveText(
    'Mean latency per call (ms)',
  );
  await page.getByRole('tab', { name: 'branch', exact: true }).click();
  await expect(page.locator('.summary-view')).toHaveCount(0);
});

test('Overview summary scatter plot and table follow the Median/Mean latency toggle', async ({
  page,
}) => {
  await page.unroute('**/data.js*');
  await page.route('**/data.js*', async (route) => {
    const response = await route.fetch();
    const { dataOpsFixture, verbFixture } =
      await import('../../../browser-fixtures');
    const doltVerb = verbFixture.find(
      (record) => record.source === 'test-fixtures/dolt-w1-8.json',
    )!;
    const doltgresVerb = verbFixture.find(
      (record) => record.source === 'test-fixtures/doltgres-w1-8.json',
    )!;
    const skewedBranchReps = Array.from({ length: 10 }, (_, idx) => ({
      status: 'OK',
      latency: idx < 9 ? 0.01 : 0.11,
      storage_delta: 4096,
    }));
    const steadyBranchReps = Array.from({ length: 10 }, () => ({
      status: 'OK',
      latency: 0.015,
      storage_delta: 8192,
    }));
    const matchedVerbs = [
      {
        ...doltVerb,
        points: doltVerb.points.map((point) =>
          point.id === 'branch:live=1'
            ? {
                ...point,
                latency: { n: 10, p50: 0.01, mean: 0.02 },
                reps: skewedBranchReps,
              }
            : point,
        ),
      },
      {
        ...doltgresVerb,
        points: doltgresVerb.points.map((point) =>
          point.id === 'branch:live=1'
            ? {
                ...point,
                latency: { n: 10, p50: 0.015, mean: 0.015 },
                reps: steadyBranchReps,
              }
            : point,
        ),
      },
    ];
    const baseDataOps = dataOpsFixture[0]!;
    const skewedReads = Array.from({ length: 10 }, (_, idx) =>
      idx < 9 ? 0.001 : 0.021,
    );
    const steadyReads = Array.from({ length: 10 }, () => 0.002);
    const matchedDataOps = [
      {
        ...baseDataOps,
        system: 'Dolt',
        source: 'test-fixtures/dolt-matched-read.json',
        workload: {
          ...baseDataOps.workload,
          calls_per_client: 10,
          warmup_calls_per_client: 2,
        },
        points: [
          {
            ...baseDataOps.points[0]!,
            intended: 10,
            successful: 10,
            failed: 0,
            samples_sec: skewedReads,
          },
        ],
      },
      {
        ...baseDataOps,
        system: 'Doltgres',
        source: 'test-fixtures/doltgres-matched-read.json',
        workload: {
          ...baseDataOps.workload,
          calls_per_client: 10,
          warmup_calls_per_client: 2,
        },
        points: [
          {
            ...baseDataOps.points[0]!,
            intended: 10,
            successful: 10,
            failed: 0,
            samples_sec: steadyReads,
          },
        ],
      },
    ];
    await route.fulfill({
      response,
      body: `${await response.text()}\nverbs.splice(0, verbs.length, ...${JSON.stringify(matchedVerbs)});\ndataOps.splice(0, dataOps.length, ...${JSON.stringify(matchedDataOps)});`,
    });
  });

  await page.goto('/#microbench');
  const summary = page.locator('#micro-overview .summary-view');
  await expect(summary.locator('figcaption')).toHaveText(
    'W = 1, 1 live branch vs. point read. Relative speed = fastest / time (1 = fastest, 0.5 = 2× slower).',
  );
  await expect(summary.locator('figcaption')).not.toContainText(
    /median latency|mean latency/i,
  );
  await expect(summary.locator('caption')).toHaveText(
    'Median latency per call (ms)',
  );
  const doltRow = summary.locator('.summary-table tbody tr').nth(0);
  await expect(doltRow).toContainText('10.00 ms');
  await expect(doltRow).toContainText('1.00 ms');
  await expect(doltRow).not.toContainText('×');

  const doltMarker = summary.locator('.summary-svg .micro-fig-marker').nth(0);
  const medianTransform = await doltMarker.evaluate(
    (el) => (el as HTMLElement).style.transform,
  );

  await page
    .locator('#micro-view')
    .getByRole('group', { name: 'Latency statistic' })
    .getByRole('button', { name: 'Mean', exact: true })
    .click();

  await expect(summary.locator('caption')).toHaveText(
    'Mean latency per call (ms)',
  );
  await expect(doltRow).toContainText('20.00 ms');
  await expect(doltRow).toContainText('3.00 ms');
  await settle(summary);
  const meanTransform = await doltMarker.evaluate(
    (el) => (el as HTMLElement).style.transform,
  );
  expect(meanTransform).not.toBe(medianTransform);
});

test('uses horizontal operation tabs with uncluttered Overview, separate Explorer tab, eight branch operations, and Data ops', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Branching operation costs',
  );
  await expect(page.locator('#page-description')).toHaveText(
    'The operation charts vary one test condition at a time. Choose Median or Mean for latency. Storage changes use the median.',
  );

  // Horizontal operation tab strip has Overview + Explorer + 8 branch operations + Data ops.
  const tablist = view.getByRole('tablist', { name: 'Branch operations' });
  await expect(tablist).toBeVisible();
  await expect(tablist.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  for (const op of [
    'Explorer',
    'branch',
    'commit',
    'reset',
    'diff',
    'merge',
    'rebase',
    'revert',
    'delete',
    'Data ops',
  ]) {
    await expect(
      tablist.getByRole('tab', { name: op, exact: true }),
    ).toBeVisible();
  }

  // No internal runner identifiers or arrow-range clutter appear in the public UI.
  await expect(view).not.toContainText(
    /microbench\.verbs|delete:parallel|delete:live|1 → 10k|1 → 128/,
  );

  // Overview stays clean at the top with summary + W = 1 baseline heatmap, without stacking the 8-card Explorer strip.
  const overview = view.locator('#micro-overview');
  await expect(
    overview.getByRole('heading', { name: 'Baseline latency by operation' }),
  ).toBeVisible();
  await expect(overview.locator('#micro-tradeoff-grid')).toHaveCount(0);
  await expect(overview.locator('.micro-op-diagram')).toHaveCount(0);
  await expect(view.locator('.micro-intro-copy')).toHaveCount(0);
  await expect(view.locator('#micro-concurrent-delete')).toHaveCount(0);

  const baselineTable = overview.getByRole('table', {
    name: 'Baseline latency by operation',
  });
  await expect(baselineTable.locator('tbody tr')).toHaveCount(8);
  await expect(baselineTable).toContainText('Forks a new state');
  await expect(baselineTable).toContainText('Removes branch');

  // Clicking a recorded baseline cell opens its evidence drawer and Escape restores focus.
  const branchCell = baselineTable.getByRole('button', {
    name: /Dolt, branch, data size \(warehouses\): W = 1/i,
  });
  await expect(branchCell).toContainText('12.50 ms');
  await expect(branchCell).toContainText('+4 KB');
  await expect(branchCell.locator('..')).toHaveClass(/\bh5\b/);
  await branchCell.click();
  const sidebar = page.locator('.ev-drawer.micro-evidence');
  await expect(sidebar).toContainText('12.50ms');
  await page.keyboard.press('Escape');
  await expect(sidebar).toHaveCount(0);
  await expect(branchCell).toBeFocused();

  // Accessibility check on Overview before navigating into Explorer.
  await settle(view);
  expect(
    (await new AxeBuilder({ page }).include('#micro-view').analyze())
      .violations,
  ).toEqual([]);

  // Explorer tab holds the 1x8 operation DAG strip and condition focus stage.
  await tablist.getByRole('tab', { name: 'Explorer', exact: true }).click();
  await expect(page).toHaveURL(/#microbench\?op=explorer/);
  const explorer = view.locator('#micro-explorer');
  const grid = explorer.locator('#micro-tradeoff-grid');
  await expect(grid.locator('figure.micro-mini-plate')).toHaveCount(8);
  await expect(grid.locator('svg.micro-dag-glyph')).toHaveCount(8);
  await expect(explorer.locator('.micro-dag-key')).toContainText('Side branch');
  await expect(grid.locator('figure.micro-mini-plate').nth(0)).toHaveClass(
    /\bis-active\b/,
  );
  await expect(grid.locator('figure.micro-mini-plate').nth(0)).toContainText(
    'Forks a new state',
  );
  await expect(grid.locator('figure.micro-mini-plate').nth(7)).toContainText(
    'Removes branch',
  );

  // Focus Stage graph column and heatmap column keep equal height across 8-row and 4-row sweeps.
  const expectEqualStageColumns = async () => {
    const graphBox = await explorer
      .locator('.micro-atlas-graph-col')
      .boundingBox();
    const tableBox = await explorer
      .locator('.micro-atlas-table-col')
      .boundingBox();
    expect(graphBox).not.toBeNull();
    expect(tableBox).not.toBeNull();
    expect(Math.abs(graphBox!.height - tableBox!.height)).toBeLessThanOrEqual(
      1,
    );
  };
  await expectEqualStageColumns();

  // Native radio condition cards switch conditions cleanly ("Behind head", "Warehouses").
  const behindHeadRadio = explorer.getByRole('radio', {
    name: /Behind head/,
  });
  await behindHeadRadio.check();
  await expect(explorer.locator('.micro-active-heading')).toHaveText(
    /branch\s*Behind head/,
  );
  await expect(explorer.locator('.micro-atlas-plot-desc')).toContainText(
    'commits behind head',
  );
  await expect(explorer).not.toContainText(
    /Source commit age|Commits behind head/,
  );

  await page.reload();
  await expect(behindHeadRadio).toBeChecked();

  // Switching to a 4-row sweep (Warehouses) still keeps equal column height.
  await explorer.getByRole('radio', { name: /Warehouses/ }).check();
  await expectEqualStageColumns();

  // Switching to another operation and back remembers the last chosen condition for branch.
  await grid.locator('.micro-mini-btn').nth(1).click();
  await expect(explorer.locator('.micro-active-heading')).toHaveText(
    /commit\s*Rows changed/,
  );
  await expect(
    explorer.locator('.micro-atlas-op-head .micro-op-desc'),
  ).toContainText('Persists uncommitted writes on a branch');
  await grid.locator('.micro-mini-btn').nth(0).click();
  await expect(explorer.locator('.micro-active-heading')).toHaveText(
    /branch\s*Warehouses/,
  );
  await explorer.getByRole('radio', { name: /Live branches/ }).check();

  // Roving tabindex on SVG markers inside the focus plot works with ArrowRight and Escape.
  const focusSvg = explorer.locator(
    '.micro-atlas-plot-plate svg.micro-fig-svg',
  );
  await expect(focusSvg.locator('.micro-fig-marker[tabindex="0"]')).toHaveCount(
    1,
  );
  const markers = focusSvg.locator('.micro-fig-marker');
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

  // Concurrent branch deletion lives under delete (Branches deleted at once).
  await grid.locator('.micro-mini-btn').nth(7).click();
  await explorer
    .getByRole('radio', { name: /Branches deleted at once/ })
    .check();
  await expect(explorer.locator('.micro-active-heading')).toHaveText(
    /delete\s*Branches deleted at once/,
  );
  await expect(
    explorer.locator('.micro-atlas-plot-plate svg.micro-fig-svg'),
  ).toHaveCount(1);
  await expect(explorer).toContainText(
    'The time is the whole batch’s wall-clock time',
  );

  // Returning to Overview and clicking an operation row opens that operation's dedicated sweep tab.
  await tablist.getByRole('tab', { name: 'Overview', exact: true }).click();
  await baselineTable
    .getByRole('button', { name: /^branch\b.*3 sweeps/i })
    .click();
  await expect(page).toHaveURL(/#microbench\?op=branch/);
  const branchSheet = view.locator('#micro-sheet-branch');
  await expect(branchSheet).toBeVisible();

  // Roving tabindex on SVG markers inside the operation plot works with ArrowRight and Escape.
  const firstSvg = branchSheet
    .locator('.micro-plate.is-active svg.micro-fig-svg')
    .first();
  await expect(firstSvg.locator('.micro-fig-marker[tabindex="0"]')).toHaveCount(
    1,
  );
  const sheetMarkers = firstSvg.locator('.micro-fig-marker');
  await sheetMarkers.nth(0).focus();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText(/storage overhead/i);
  const operationTipText = await tip.textContent();
  await page.keyboard.press('ArrowRight');
  await expect(sheetMarkers.nth(1)).toBeFocused();
  await expect(sheetMarkers.nth(1)).toHaveAttribute('tabindex', '0');
  await expect(sheetMarkers.nth(0)).toHaveAttribute('tabindex', '-1');
  await expect(tip).not.toHaveText(operationTipText ?? '');
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
});

test('search and filters narrow Microbench systems, span full width below controls, and offer clear/reset actions', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  const baseline = view.getByRole('table', {
    name: 'Baseline latency by operation',
  });
  const search = page.getByRole('searchbox', {
    name: 'Search systems and configurations',
  });

  // Search matches displayed system names and resets cleanly from an empty match state.
  await search.fill('Doltgres');
  await expect(baseline.getByRole('columnheader')).toHaveCount(2);
  await expect(baseline.getByRole('columnheader').nth(1)).toContainText(
    'Doltgres',
  );
  await search.fill('no-such-engine');
  await expect(view.locator('.micro-empty')).toContainText(
    'No system matches “no-such-engine”.',
  );
  await view.getByRole('button', { name: 'Clear the search' }).click();
  await expect(search).toHaveValue('');
  await expect(baseline.getByRole('columnheader')).toHaveCount(5);

  // Filters open as a full-width bar beneath the toolbar controls without shifting the top row.
  const actionsBox = await view
    .locator('.micro-table-actions .controls')
    .boundingBox();
  await page.locator('#matrix-filter-toggle').click();
  const filterBar = page.locator('#micro-filters');
  await expect(filterBar).toBeVisible();
  const filterBarBox = await filterBar.boundingBox();
  expect(filterBarBox!.y).toBeGreaterThanOrEqual(
    actionsBox!.y + actionsBox!.height - 1,
  );

  // Unchecking a system narrows the table immediately and Reset filters restores all columns.
  await page.locator('#micro-chip-system summary').click();
  await page
    .locator('#micro-chip-system')
    .getByRole('checkbox', { name: 'Dolt', exact: true })
    .uncheck();
  await expect(baseline.getByRole('columnheader')).toHaveCount(4);
  await page.getByRole('button', { name: 'Reset filters' }).click();
  await expect(baseline.getByRole('columnheader')).toHaveCount(5);
});

test('shows operation sheet subtitle without repeating operation name in condition plots or table header', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  const tablist = view.getByRole('tablist', { name: 'Branch operations' });

  await tablist.getByRole('tab', { name: 'commit', exact: true }).click();
  await expect(page).toHaveURL(/#microbench\?op=commit/);

  const sheet = view.locator('#micro-sheet-commit');
  await expect(sheet.getByRole('heading', { level: 2 })).toHaveText('commit');
  await expect(sheet.locator('.micro-op-desc')).toContainText(
    'Persists uncommitted writes on a branch as an immutable commit snapshot.',
  );
  const commitDiagram = sheet.locator('figure.micro-op-diagram');
  await expect(commitDiagram).toHaveAttribute('data-operation', 'commit');
  await expect(commitDiagram).toContainText(
    'Appends one commit snapshot to head',
  );
  await expect(
    commitDiagram.getByRole('img', { name: 'commit operation diagram' }),
  ).toBeVisible();
  await commitDiagram.getByRole('button', { name: 'Replay' }).click();
  await expect(commitDiagram).toHaveClass(/\bplay\b/);

  // Condition plots show only the condition name, never repeating "commit".
  const plateBtns = sheet.locator('.micro-plate-btn');
  await expect(plateBtns).toHaveCount(2);
  await expect(plateBtns.nth(0)).toHaveText('Rows changed');
  await expect(plateBtns.nth(1)).toHaveText('Warehouses');
  await expect(plateBtns.nth(0)).toHaveAttribute('aria-pressed', 'true');

  // Focused sweep table first column header shows only "Rows changed", never "commit", with condition description above it.
  await expect(sheet.locator('.micro-sweep-desc')).toContainText(
    'Rows changed. Commits 1 to 10,000 uncommitted row updates',
  );
  const table = sheet.getByRole('table');
  const headers = table.getByRole('columnheader');
  await expect(headers.nth(0)).toHaveText('Rows changed');

  // Switching condition plot to Warehouses updates the description, table, and URL hash cleanly.
  await plateBtns.nth(1).click();
  await expect(page).toHaveURL(/op=commit&cond=scale/);
  await expect(sheet.locator('.micro-sweep-desc')).toContainText(
    'Warehouses. Commits uncommitted row updates as database size grows across CH-benCHmark warehouses W. The default is 100 rows.',
  );
  await expect(headers.nth(0)).toHaveText('Warehouses');
  await expect(table).toContainText('W = 1');
  await expect(table).toContainText('W = 8');

  // Switching to branch preserves the active scale condition family.
  await tablist.getByRole('tab', { name: 'branch', exact: true }).click();
  await expect(page).toHaveURL(/op=branch&cond=scale/);
  const branchSheet = view.locator('#micro-sheet-branch');
  await expect(
    branchSheet.getByRole('table').getByRole('columnheader').nth(0),
  ).toHaveText('Warehouses');
  await expect(branchSheet.getByRole('table')).toContainText('12.50 ms');
  await expect(branchSheet.getByRole('table')).toContainText('+4 KB');

  // Delete tab excludes delete:live and shows Branches deleted at once batch axis.
  await tablist.getByRole('tab', { name: 'delete', exact: true }).click();
  const deleteSheet = view.locator('#micro-sheet-delete');
  await expect(deleteSheet.locator('figure.micro-op-diagram')).toHaveAttribute(
    'data-operation',
    'delete',
  );
  await expect(deleteSheet.locator('.micro-plate-btn')).toHaveCount(4);
  await expect(deleteSheet).not.toContainText('Live branches');
  await deleteSheet
    .getByRole('button', { name: /Branches deleted at once/ })
    .click();
  await expect(deleteSheet).toContainText(
    'The time is the whole batch’s wall-clock time',
  );
  await deleteSheet
    .getByRole('button', { name: /Dolt, delete, branches deleted at once: 8/ })
    .click();
  const sidebar = page.locator('.ev-drawer.micro-evidence');
  await expect(sidebar).toContainText('Median of 10 timed batches');
  await expect(sidebar).toContainText('Timed batches10');
  await expect(sidebar).toContainText('Clients8, one per branch');
  await expect(sidebar).toContainText('One batch is one latency sample.');
  await expect(sidebar).toContainText('Median storage overhead−8 KB');
  await expect(sidebar).toContainText('Batch measurement');
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
});

test('toggles between Simulation and Native only cohorts with balanced segmented control, tooltip, and protocol isolation', async ({
  page,
}) => {
  await page.goto('/#microbench?op=branch&cond=live');
  const view = page.locator('#micro-view');
  const modeGroup = view.getByRole('group', { name: 'Execution mode' });
  const simButton = modeGroup.getByRole('button', {
    name: 'Simulation enabled',
    exact: true,
  });
  const nativeButton = modeGroup.getByRole('button', {
    name: 'Native only',
    exact: true,
  });
  await expect(simButton).toHaveAttribute('aria-pressed', 'true');
  await expect(nativeButton).toHaveAttribute('aria-pressed', 'false');
  await expect(simButton.locator('svg.mode-icon')).toHaveCount(1);
  const [simBox, nativeBox] = await Promise.all([
    simButton.boundingBox(),
    nativeButton.boundingBox(),
  ]);
  expect(Math.abs(simBox!.width - nativeBox!.width)).toBeLessThanOrEqual(2);
  await expect(view.locator('.micro-mode-note')).toHaveCount(0);

  // Hovering or activating the info button explains both execution modes.
  await view.getByRole('button', { name: 'About execution modes' }).focus();
  const tip = page.getByRole('tooltip');
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('Execution mode');
  await expect(tip).toContainText('versioned data');
  await page.keyboard.press('Escape');

  const table = view.getByRole('table');
  const headers = table.getByRole('columnheader');
  await expect(headers.nth(1)).toHaveAccessibleName(
    /Dolt v1.0, Simulation enabled/,
  );
  await expect(headers.nth(2)).toHaveAccessibleName(
    /Doltgres v1.0, Simulation enabled/,
  );

  // Protocol groups stay separate: 10-run Dolt gets heat class, 9-run and 3-run DBs do not.
  const liveRow = table.getByRole('row').filter({
    has: page.getByRole('button', {
      name: /Nine-run DB, branch, live branches: 1/,
    }),
  });
  await expect(liveRow.locator('td').nth(0)).toHaveClass(/\bh5\b/);
  await expect(liveRow.locator('td').nth(2)).not.toHaveClass(/\bh[1-5]\b/);
  await expect(liveRow.locator('td').nth(3)).not.toHaveClass(/\bh[1-5]\b/);

  // Selecting Native only switches cleanly to Native-only runs and persists in URL hash.
  await nativeButton.click();
  await expect(page).toHaveURL(/mode=native/);
  await expect(nativeButton).toHaveAttribute('aria-pressed', 'true');
  await expect(headers).toHaveCount(2);
  await expect(headers.nth(1)).toHaveAccessibleName(/Dolt v1.0, Native only/);
  const nativeCell = table.getByRole('button', {
    name: /Dolt, branch, live branches: 1\./,
  });
  await expect(nativeCell).toContainText('12.50 ms');
  await nativeCell.click();
  const sidebar = page.locator('.ev-drawer.micro-evidence');
  await expect(sidebar).toContainText('Execution modeNative only');
  await page.keyboard.press('Escape');

  // Reloading preserves mode=native, op, and cond.
  await page.reload();
  await expect(nativeButton).toHaveAttribute('aria-pressed', 'true');
  await expect(simButton).toHaveAttribute('aria-pressed', 'false');
  await expect(headers.nth(1)).toHaveAccessibleName(/Dolt v1.0, Native only/);
});

test('switches latency via segmented Median/Mean toggle and updates cells and open evidence together', async ({
  page,
}) => {
  await page.goto('/#microbench?op=commit&cond=rows');
  const view = page.locator('#micro-view');
  const selector = view.getByRole('group', { name: 'Latency statistic' });
  await expect(selector).toHaveClass(/modes-segmented/);
  await expect(
    selector.getByRole('button', { name: 'Median', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');

  const table = view.getByRole('table');
  const skewed = table.getByRole('button', {
    name: /Dolt, commit, rows changed: 1\./,
  });
  await expect(skewed).toContainText('10.00 ms');
  await skewed.click();
  const sidebar = page.locator('.ev-drawer.micro-evidence');
  await expect(sidebar.locator('.reading')).toContainText('10.00ms');
  await expect(sidebar.locator('.reading')).toContainText(
    'Median of 10 timed runs after 3 warm-up runs.',
  );
  await page.keyboard.press('Escape');

  await selector.getByRole('button', { name: 'Mean', exact: true }).click();
  await expect(page).toHaveURL(/stat=mean/);
  await expect(skewed).toContainText('20.00 ms');
  await skewed.click();
  await expect(sidebar.locator('.reading')).toContainText('20.00ms');
  await expect(sidebar.locator('.reading')).toContainText(
    'Mean of 10 timed runs after 3 warm-up runs.',
  );
  await expect(sidebar).toContainText('Median latency10.00 ms');
  await expect(sidebar).toContainText('Mean latency20.00 ms');
  await expect(view).not.toContainText('Plots always show Median latency.');
  await page.keyboard.press('Escape');

  // Three-run summary without individual latencies shows "No mean recorded" cleanly, and plots follow Mean.
  await page.goto('/#microbench?op=branch&cond=live');
  const three = view.getByRole('button', {
    name: /Three-run DB, branch, live branches: 1/,
  });
  await expect(three).toContainText('9.00 s');
  await three.click();
  await expect(sidebar).toContainText('Mean latencyNot recorded');
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await selector.getByRole('button', { name: 'Mean', exact: true }).click();
  await expect(view.locator('svg.micro-fig-svg').first()).toContainText(
    'Mean latency',
  );
  await expect(three).toContainText('No mean recorded');
  await three.click();
  await expect(sidebar.locator('.reading')).toContainText('No mean recorded');
  await expect(sidebar.locator('.reading .status-chip')).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('opens engine evidence with measurement note, measured zero vs unmeasured storage, and focus restoration', async ({
  page,
}) => {
  await page.goto('/#microbench?op=branch&cond=scale');
  const view = page.locator('#micro-view');
  const cell = view.getByRole('button', {
    name: /Dolt, branch, data size \(warehouses\): W = 1/i,
  });
  await cell.click();
  const sidebar = page.locator('.ev-drawer.micro-evidence');
  await expect(sidebar).toHaveCSS('position', 'fixed');
  await expect(sidebar.getByRole('heading', { name: 'Dolt' })).toBeFocused();
  await expect(sidebar).toContainText('12.50ms');
  await expect(sidebar).toContainText('Median storage overhead+4 KB');
  await expect(sidebar).toContainText('Timed runs10');
  await expect(sidebar).toContainText('Warm-up runs3');
  await expect(sidebar).toContainText('Failed runs0');
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
  await expect(page.locator('dialog.ev-drawer:modal')).toHaveCount(1);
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

  // Measured 0 B stays distinct from unmeasured storage.
  await page.goto('/#microbench?op=branch&cond=age');
  await view
    .getByRole('button', {
      name: /Dolt, branch, source commit age \(commits behind head\): 0\./,
    })
    .click();
  await expect(sidebar).toContainText('Median storage overhead0 B');
  await expect(sidebar).toContainText(
    'Storage scopeThe database’s storage, read before and after each timed run, outside the timer. 10 readings.',
  );
  await page.keyboard.press('Escape');

  await page.goto('/#microbench?op=commit&cond=rows');
  await view
    .getByRole('button', { name: /Dolt, commit, rows changed: 1\./ })
    .click();
  await expect(sidebar).toContainText('Median storage overheadNot measured');
  await expect(sidebar).not.toContainText('Storage scope');
  await page.keyboard.press('Escape');
});

test('shows Data ops in its own tab with a distribution from 101 raw samples only', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const view = page.locator('#micro-view');
  await view
    .getByRole('tablist', { name: 'Branch operations' })
    .getByRole('tab', { name: 'Data ops', exact: true })
    .click();
  await expect(page).toHaveURL(/op=data/);

  await expect(
    view.getByRole('heading', { name: 'Point and range data operations' }),
  ).toBeVisible();

  const singleTable = view.getByRole('table', {
    name: /Single client/,
  });
  const concurrentTable = view.getByRole('table', {
    name: /Concurrent clients/,
  });
  await expect(singleTable).toBeVisible();
  await expect(concurrentTable).toBeVisible();
  await expect(view.locator('.dataops-chart-plate')).toHaveCount(2);

  for (const operation of [
    'Point read',
    'Range read',
    'Point update',
    'Range update',
  ]) {
    await expect(
      singleTable.getByRole('rowheader', { name: operation }),
    ).toBeVisible();
    await expect(
      concurrentTable.getByRole('rowheader', { name: operation }),
    ).toBeVisible();
  }
  const sidebar = page.locator('.ev-drawer.micro-evidence');
  const singleCell = (operation: string) =>
    singleTable.getByRole('button', {
      name: new RegExp(`Dolt, ${operation}, 1 client\\.`),
    });
  const concurrentCell = (operation: string) =>
    concurrentTable.getByRole('button', {
      name: new RegExp(`Dolt, ${operation}, 4 clients\\.`),
    });
  await expect(view.locator('#data-operations')).toContainText(
    'The columns ran different workloads.',
  );
  await expect(
    singleTable.getByRole('columnheader', { name: /Doltgres/ }),
  ).toContainText('50 calls per client, range 10');

  // 101 identical samples draw one step with one latency label.
  await singleTable
    .getByRole('button', { name: /Doltgres, Point read, 1 client\./ })
    .click();
  await expect(
    sidebar.getByRole('img', {
      name: /Empirical cumulative distribution of 101 timed latency samples, from 3\.00 ms to 3\.00 ms/,
    }),
  ).toBeVisible();
  await expect(sidebar.locator('.ecdf text.ecdf-tick')).toHaveCount(4);
  await page.keyboard.press('Escape');

  // 100 samples: measurement note, zero ECDF.
  await singleCell('Point read').click();
  await expect(sidebar).toContainText('Timed calls, successful100');
  await expect(sidebar).toContainText('This cell has 100 timed calls.');
  await expect(sidebar.locator('.ecdf')).toHaveCount(0);
  await expect(sidebar).toContainText('Median storage overhead per call0 B');
  await page.keyboard.press('Escape');
  await expect(singleCell('Point read')).toBeFocused();

  // 101 samples: empirical CDF plotted.
  await singleCell('Range read').click();
  await expect(
    sidebar.getByRole('img', {
      name: /Empirical cumulative distribution of 101 timed latency samples/,
    }),
  ).toBeVisible();
  await page.keyboard.press('Escape');

  // Partial failure keeps throughput visible without fastest-run shading; zero-success remains explicit.
  const partialCell = concurrentCell('Range read');
  await expect(partialCell).toContainText(/ops\/s/);
  await expect(partialCell).toContainText('4 failed');
  await expect(partialCell.locator('..')).not.toHaveClass(/\bh[1-5]\b/);
  const zeroFailBtn = concurrentTable.getByRole('button', {
    name: /Doltgres, Range update, 4 clients\./,
  });
  await expect(zeroFailBtn.locator('..')).toHaveClass(/\bna\b/);
  await expect(zeroFailBtn).toContainText('✗');
  await expect(zeroFailBtn).toContainText('Failed');

  // Mean toggle updates skewed DataOps cell.
  const skewed = singleCell('Point update');
  await expect(skewed).toContainText('2.25 ms');
  await page.getByRole('button', { name: 'Mean', exact: true }).click();
  await expect(skewed).toContainText('4.22 ms');
  expect(
    (await new AxeBuilder({ page }).include('#data-operations').analyze())
      .violations,
  ).toEqual([]);
});

test('keeps unsupported, timed-out, and missing operations explicit with ✗ marks on phones', async ({
  page,
}) => {
  await page.goto('/#microbench?op=merge&cond=rows');
  const view = page.locator('#micro-view');
  const unsupported = view.getByRole('button', {
    name: /Unsupported.*Dolt, merge, rows changed per side: 100/i,
  });
  await expect(unsupported.locator('..')).toHaveClass(/\bna\b/);
  await expect(unsupported.locator('..')).not.toHaveClass(/\bh[1-5]\b/);
  await expect(unsupported).toContainText('✗');
  await expect(unsupported).toContainText('Unsupported');
  await expect(unsupported).not.toContainText('4.00 ms');
  await unsupported.click();
  const sidebar = page.locator('.micro-evidence');
  await expect(sidebar.locator('.reading')).toContainText('✗');
  await expect(sidebar).toContainText(
    'merge is unsupported by this implementation',
  );
  await page.keyboard.press('Escape');

  await page.goto('/#microbench?op=rebase&cond=commits');
  const timedOut = view.getByRole('button', {
    name: /Timed out.*Dolt, rebase, commits on the branch: 128/i,
  });
  await expect(timedOut).toContainText('✗');
  await expect(timedOut).toContainText('Timed out');
  await timedOut.click();
  await expect(sidebar).toContainText(
    'Rebase exceeded its 120-second deadline.',
  );
  await page.keyboard.press('Escape');

  await page.goto('/#microbench?op=reset&cond=distance');
  await expect(view.getByRole('table')).toContainText('—');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    view.getByRole('tablist', { name: 'Branch operations' }),
  ).toBeVisible();
  await settle(view);
  expect(
    (await new AxeBuilder({ page }).include('#micro-view').analyze())
      .violations,
  ).toEqual([]);
});

test('links inline Measurement rules to the methodology page', async ({
  page,
}) => {
  await page.goto('/#microbench');
  await page
    .locator('#micro-view')
    .getByRole('link', { name: 'Measurement rules' })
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
    'Neon runs as a hosted service in us-east-1',
  );
  await expect(methodology).not.toContainText(
    /data operations|\bexec\b|delete:parallel|delete:live|\bcontrol\b|microbench\.verbs/i,
  );
  const extension = page.locator('#dataops-methodology');
  await expect(extension).not.toContainText(/extension lane/i);
  await expect(extension).toContainText(
    'Median (default) or mean latency of the successful timed calls from one client.',
  );
  await expect(extension).toContainText(
    'Successful calls divided by the wall-clock seconds of the timed interval',
  );
});
