import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import {
  installBenchmarkFixtures,
  installVerbFixture,
} from './browser-fixtures';

test('classic bundles render directly from generated files', async ({
  page,
}) => {
  // A board with the pages and no record: the generated site is the same on every machine, whatever runs the
  // checkout holds.
  const board = mkdtempSync(join(tmpdir(), 'branchbench-empty-board-'));
  try {
    for (const name of [
      'index.html',
      'run.html',
      'architecture.html',
      'styles.css',
      'vendor-LICENSE.txt',
      'js',
      'fonts',
    ])
      cpSync(resolve('leaderboard', name), join(board, name), {
        recursive: true,
      });
    execFileSync(
      'uv',
      [
        'run',
        '--frozen',
        'python',
        '-m',
        'leaderboard.site',
        '--phase',
        'local',
        '--board',
        board,
      ],
      { stdio: 'pipe' },
    );
    await renderGeneratedFiles(page, join(board, '.site', 'local'));
  } finally {
    rmSync(board, { recursive: true, force: true });
  }
});

async function renderGeneratedFiles(page: Page, site: string) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(
    pathToFileURL(join(site, 'index.html')).href + '#agent-workflows',
  );
  await expect(page.locator('#macro-table tbody tr')).toHaveCount(1);
  await expect(page.locator('#macro-table tbody')).toContainText(
    'No macrobenchmark results for this host configuration.',
  );
  await page.getByRole('tab', { name: 'Microbench' }).click();
  await expect(page.locator('.micro-operations')).toHaveCount(0);
  await expect(page.locator('#micro-view').getByRole('status')).toContainText(
    'No verified engine results.',
  );
  await page.goto(pathToFileURL(join(site, 'run.html')).href);
  await expect(page.locator('#run-form')).toBeVisible();
  expect(errors).toEqual([]);
}

test('explorer navigation preserves copied host links and heading focus', async ({
  page,
  context,
}) => {
  await installBenchmarkFixtures(context);
  await page.goto('/#agent-workflows');
  await page
    .getByRole('combobox', { name: 'Host CPU configuration', exact: true })
    .click();
  await page.getByRole('option', { name: /16 logical CPUs/ }).click();
  const href = await page.locator('#nav-workflows').getAttribute('href');
  expect(href).toContain('host=');
  const copied = await context.newPage();
  await copied.goto('/' + href);
  await expect(
    copied.getByRole('combobox', {
      name: 'Host CPU configuration',
      exact: true,
    }),
  ).toContainText('16 logical CPUs');
  await copied.close();
  await page.locator('#nav-workflows').click();
  await page.locator('#nav-workflows').click();
  await expect(page.locator('#leaderboard-title')).toBeFocused();
  await expect(page.locator('#leaderboard-title')).toHaveText('Six scenarios');
  await page.locator('#nav-board').click();
  await expect(page.locator('#leaderboard-title')).toBeFocused();
  await expect(page.locator('#macro-table tbody tr')).toHaveCount(8);
});

test('skip links focus the current content without changing the leaderboard view', async ({
  page,
}) => {
  for (const [route, main] of [
    ['/#workflows', '#main-content'],
    ['/#ranking', '#main-content'],
    ['/#methodology', '#main-content'],
    ['/architecture.html', '#main-content'],
    ['/run.html#agent-workflows', '#wizard'],
  ]) {
    await page.goto(route);
    await page.locator('.skip-link').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(main)).toBeFocused();
    if (!route.includes('.html')) {
      expect(new URL(page.url()).hash).toBe(route.slice(1));
    }
  }
});

test('the timetable keeps its sideways scroll across explorer navigation and resets after a suite switch', async ({
  page,
}) => {
  await installBenchmarkFixtures(page);
  // The phone layout fixes the timetable wider than the screen. The brand and footer links stay visible at this width.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#agent-workflows');
  const scroller = page.locator('.scroll', {
    has: page.locator('#macro-table'),
  });
  await expect
    .poll(() =>
      scroller.evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBeGreaterThan(180);
  await scroller.evaluate((element) => {
    element.scrollLeft = 180;
  });
  await page
    .locator('footer')
    .getByRole('link', { name: 'Workflows', exact: true })
    .click();
  await expect(page.locator('#workflow-name')).toBeVisible();
  await page.locator('header details.menu > summary').click();
  await page
    .locator('header details.menu')
    .getByRole('link', { name: 'Leaderboard', exact: true })
    .click();
  await expect(page.locator('#macro-table tbody tr')).toHaveCount(8);
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollLeft))
    .toBe(180);
  await page.getByRole('tab', { name: 'Microbench' }).click();
  await page.getByRole('tab', { name: 'Macrobench' }).click();
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollLeft))
    .toBe(0);
});

test('clicking the brand link forces a full reload back to the main page', async ({
  page,
}) => {
  await installBenchmarkFixtures(page);
  await page.goto('/#microbench');
  await expect(page.locator('#micro-view')).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __brandReload?: number }).__brandReload = 1;
  });
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('link', { name: 'BranchBench2 home' }).click(),
  ]);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('#macro-view')).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __brandReload?: number }).__brandReload ?? null,
    ),
  ).toBeNull();

  await page.evaluate(() => {
    (window as unknown as { __brandReload?: number }).__brandReload = 2;
  });
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('link', { name: 'BranchBench2 home' }).click(),
  ]);
  await expect(page).toHaveURL(/\/$/);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __brandReload?: number }).__brandReload ?? null,
    ),
  ).toBeNull();
});

test('loading existing entry links does not rewrite their hashes', async ({
  page,
}) => {
  await installBenchmarkFixtures(page);
  const entries: readonly (readonly [string, string, number])[] = [
    ['', '#macro-table tbody tr', 8],
    ['#leaderboard', '#macro-table tbody tr', 8],
    // Seven ranked systems, the "Not ranked" heading and one unranked system.
    ['#ranking?workflow=ops_agent', '#ranking-view .rank-t tbody tr', 9],
    ['#microbench?sort=branch', '#micro-view', 1],
  ];
  for (const [hash, rows, count] of entries) {
    await page.goto('/' + hash);
    await expect(page.locator(rows)).toHaveCount(count);
    expect(new URL(page.url()).hash).toBe(hash);
  }
});

test('missing optional macro data does not blank the microbenchmark', async ({
  page,
}) => {
  await installVerbFixture(page);
  await page.route('**/macro-data.js', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/#microbench');
  await expect(page.locator('#micro-view')).toBeVisible();
  expect(errors).toEqual([]);
});
