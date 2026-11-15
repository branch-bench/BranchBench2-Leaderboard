import { expect, test } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

test('large matrices paginate without changing their comparison baseline', async ({
  page,
}) => {
  await page.route('**/data.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        (await response.text()) +
        `
const template=data.find(record=>record.demo && record.environment.cpus===8);
for(let i=0;i<51;i++)data.push({...template,system:'Additional '+i,source:'additional/'+i+'.json'});
`,
    });
  });
  await page.goto('/#microbench');
  await expect(page.locator('#groups tbody tr')).toHaveCount(50);
  const scores = await page
    .locator('#groups .score-value')
    .first()
    .textContent();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('#groups tbody tr')).toHaveCount(11);
  await expect(
    page.getByRole('button', { name: 'Next', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(page.locator('#groups .score-value').first()).toHaveText(
    scores!,
  );
  await page
    .getByRole('searchbox', { name: 'Search systems and configurations' })
    .fill('Additional');
  await expect(page.locator('#groups tbody tr')).toHaveCount(50);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('#groups tbody tr')).toHaveCount(1);
});

test('matrix cells preserve keyboard movement, pinning, and scroll position', async ({
  page,
}) => {
  await page.goto('/#microbench');
  const cells = page.locator('#groups tbody tr').first().locator('.cell');
  await cells.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(cells.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(cells.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(cells.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(
    page.locator('#groups tbody tr').nth(1).locator('.cell').first(),
  ).toBeFocused();
  await page.locator('#matrix-columns summary').click();
  await page
    .getByRole('button', { name: 'Pin Point read', exact: true })
    .click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#groups thead th').nth(2)).toHaveClass(
    /pinned-col/,
  );
  await page.reload();
  await expect(page.locator('#groups thead th').nth(2)).toContainText(
    'Point read',
  );
  const scroller = page.locator('#groups .scroll');
  await scroller.evaluate((element) => {
    element.scrollLeft = 120;
  });
  const before = await scroller.evaluate((element) => element.scrollLeft);
  await page.getByRole('button', { name: 'Best repeat', exact: true }).click();
  expect(await scroller.evaluate((element) => element.scrollLeft)).toBe(before);
});

test('classic bundles render directly from generated files', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(
    pathToFileURL(resolve('leaderboard/.site/local/index.html')).href +
      '#agent-workflows',
  );
  await expect(page.locator('#macro-table tbody tr')).toHaveCount(10);
  await page.getByRole('tab', { name: 'Microbench' }).click();
  await expect(page.locator('#groups tbody tr')).toHaveCount(10);
  await page.goto(
    pathToFileURL(resolve('leaderboard/.site/local/run.html')).href,
  );
  await expect(page.locator('#run-form')).toBeVisible();
  expect(errors).toEqual([]);
});

test('explorer navigation preserves copied host links and heading focus', async ({
  page,
  context,
}) => {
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
  await expect(page.locator('#leaderboard-title')).toHaveText(
    'Explore agent workflows.',
  );
  await page.locator('#nav-board').click();
  await expect(page.locator('#leaderboard-title')).toBeFocused();
  await expect(page.locator('#macro-table tbody tr')).toHaveCount(10);
});

test('the timetable keeps its sideways scroll across explorer navigation and resets after a suite switch', async ({
  page,
}) => {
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
  await page.getByRole('link', { name: 'BranchBench2 home' }).click();
  await expect(page.locator('#macro-table tbody tr')).toHaveCount(10);
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollLeft))
    .toBe(180);
  await page.getByRole('tab', { name: 'Microbench' }).click();
  await page.getByRole('tab', { name: 'Macrobench' }).click();
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollLeft))
    .toBe(0);
});

test('loading existing entry links does not rewrite their hashes', async ({
  page,
}) => {
  const entries: readonly (readonly [string, string, number])[] = [
    ['', '#macro-table tbody tr', 10],
    ['#leaderboard', '#macro-table tbody tr', 10],
    // Nine ranked systems, the "Not ranked" heading and one unranked system.
    ['#ranking?workflow=ops_agent', '#ranking-view .rank-t tbody tr', 11],
    ['#microbench?sort=branch', '#groups tbody tr', 10],
  ];
  for (const [hash, rows, count] of entries) {
    await page.goto('/' + hash);
    await expect(page.locator(rows)).toHaveCount(count);
    expect(new URL(page.url()).hash).toBe(hash);
  }
  await page.getByRole('button', { name: 'Best repeat', exact: true }).click();
  await expect(page).toHaveURL(/#microbench\?try=best/);
});

test('missing optional macro data does not blank the microbenchmark', async ({
  page,
}) => {
  await page.route('**/macro-data.js', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/#microbench');
  await expect(page.locator('#groups tbody tr')).toHaveCount(10);
  expect(errors).toEqual([]);
});
