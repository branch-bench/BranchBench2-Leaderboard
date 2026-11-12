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
  const cells = page
    .locator('#groups tbody tr')
    .first()
    .locator('.cell-inspect');
  await cells.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(cells.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(cells.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(cells.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(
    page.locator('#groups tbody tr').nth(1).locator('.cell-inspect').first(),
  ).toBeFocused();
  await page.locator('#matrix-columns summary').click();
  await page
    .getByRole('button', { name: 'Pin Point read', exact: true })
    .click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#groups thead th').nth(1)).toHaveClass(
    /pinned-col/,
  );
  await page.reload();
  await expect(page.locator('#groups thead th').nth(1)).toContainText(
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
  await expect(page.locator('#macro-groups tbody tr')).toHaveCount(10);
  await page.getByRole('tab', { name: 'Microbench' }).click();
  await expect(page.locator('#groups tbody tr')).toHaveCount(10);
  await page.goto(
    pathToFileURL(resolve('leaderboard/.site/local/run.html')).href,
  );
  await expect(page.locator('#run-form')).toBeVisible();
  expect(errors).toEqual([]);
});

test('explorer navigation preserves copied host links, heading focus, and matrix scroll', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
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
  const scroller = page.locator('#macro-groups .scroll');
  await scroller.evaluate((element) => {
    element.scrollLeft = 180;
  });
  await page.locator('#nav-workflows').click();
  await page.locator('#nav-workflows').click();
  await expect(page.locator('#leaderboard-title')).toBeFocused();
  await page.locator('#nav-board').click();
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
  for (const hash of ['', '#leaderboard', '#microbench?sort=branch']) {
    await page.goto('/' + hash);
    await expect(
      page.locator(
        hash.startsWith('#microbench')
          ? '#groups tbody tr'
          : '#macro-groups tbody tr',
      ),
    ).toHaveCount(10);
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
