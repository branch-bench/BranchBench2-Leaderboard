import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/#microbench');
  await expect(page.locator('#groups tbody tr')).toHaveCount(10);
});

test('matrix presentation never changes microbenchmark score baselines', async ({
  page,
}) => {
  const scores = await page
    .locator('#groups tbody tr')
    .evaluateAll((rows) =>
      Object.fromEntries(
        rows.map((row) => [
          row.querySelector('.system-name')?.textContent,
          [...row.querySelectorAll('.score-value')].map(
            (value) => value.textContent,
          ),
        ]),
      ),
    );
  await page
    .getByRole('searchbox', { name: 'Search systems and configurations' })
    .fill('Dolt');
  const visible = page.locator('#groups tbody tr');
  expect(await visible.count()).toBeGreaterThan(0);
  for (const row of await visible.all()) {
    const name = await row.locator('.system-name').textContent();
    expect(await row.locator('.score-value').allTextContents()).toEqual(
      scores[name!],
    );
  }
  await page.locator('#matrix-columns summary').click();
  await page.locator('#column-read').uncheck();
  await page.locator('#column-read').press('Escape');
  await expect(
    page.getByRole('columnheader', {
      name: 'Sort by Point read, fastest first',
    }),
  ).toHaveCount(0);
  for (const row of await visible.all()) {
    const name = await row.locator('.system-name').textContent();
    expect(await row.locator('.score-value').allTextContents()).toEqual(
      scores[name!],
    );
  }
  await page.reload();
  await expect(
    page.getByRole('searchbox', { name: 'Search systems and configurations' }),
  ).toHaveValue('Dolt');
  await expect(
    page.getByRole('columnheader', {
      name: 'Sort by Point read, fastest first',
    }),
  ).toHaveCount(0);
});

test('matrix heading distinguishes presentation sorting from benchmark ranking', async ({
  page,
}) => {
  const heading = page.locator('#groups .group-count');
  await expect(heading).toHaveText(
    '10 systems · ranked by First query · lower is better',
  );
  await page
    .getByRole('button', {
      name: 'Sort by Point read, fastest first',
      exact: true,
    })
    .click();
  await expect(heading).toHaveText(
    '10 systems · sorted by Point read · rank: First query',
  );
  await page
    .getByRole('button', {
      name: 'Sort by First query, fastest first',
      exact: true,
    })
    .click();
  await expect(heading).toHaveText(
    '10 systems · ranked by First query · lower is better',
  );
});

test('micro evidence starts with its result and restores focus after closing', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Best repeat', exact: true }).click();
  const cell = page.locator('#groups .cell-inspect').first();
  await cell.click();
  await expect(page.locator('#run-dialog')).toBeVisible();
  await expect(
    page.locator('#run-body > .selected-result').first(),
  ).toBeVisible();
  await expect(page.locator('#run-body')).toContainText('Every try');
  await expect(page.locator('#run-body')).toContainText('Best repeat · used');
  await expect(page.locator('#close-run')).toBeFocused();
  await page.locator('#run-body').evaluate((body) => {
    body.scrollTop = 500;
  });
  await page.locator('#close-run').click();
  await expect(cell).toBeFocused();
  await cell.click();
  expect(
    await page.locator('#run-body').evaluate((body) => body.scrollTop),
  ).toBe(0);
  await page.keyboard.press('Escape');
  await expect(cell).toBeFocused();
});

test('one read or write workload stays selected and survives reload', async ({
  page,
}) => {
  await page.locator('#matrix-filter-toggle').click();
  await page.locator('#score-inputs summary').click();
  const inputs = page.locator('#score-input-options input');
  await expect(inputs).toHaveCount(5);
  for (let index = 0; index < 4; index++) await inputs.nth(index).uncheck();
  await expect(inputs.last()).toBeChecked();
  await expect(inputs.last()).toBeDisabled();
  await expect(page).toHaveURL(/workloads=range_update/);
  await page.reload();
  await page.locator('#matrix-filter-toggle').click();
  await page.locator('#score-inputs summary').click();
  await expect(page.locator('#score-input-options input:checked')).toHaveCount(
    1,
  );
  await expect(
    page.locator('#score-input-options input:checked'),
  ).toBeDisabled();
  await expect(page.locator('#groups thead')).toContainText(
    'Reads & writes (1 of 5)',
  );
});

test('operation deep links preserve their procedure and return to the pinned metric', async ({
  page,
}) => {
  await page.goto('/#dataset?operation=range_update');
  await expect(page.locator('#operation-name')).toHaveText('Range update');
  await expect(page.locator('#operation-query')).toContainText(
    'WHERE i_id >= :first_key',
  );
  await expect(page.locator('#operation-protocol-note')).toContainText(
    'Each workload uses its own child branch',
  );
  await expect(page.locator('#operation-steps li')).toHaveCount(4);
  await expect(page.locator('#operation-scene canvas')).toHaveAttribute(
    'aria-label',
    /Range update:/,
  );
  await page.locator('#operation-leaderboard').click();
  await expect(page).toHaveURL(/metric=range_update/);
  await expect(page).toHaveURL(/pin=range_update/);
  await expect(page.locator('#groups th.pinned-col')).toContainText(
    'Range update',
  );
});
