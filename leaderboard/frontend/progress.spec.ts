import { expect, test } from '@playwright/test';

const checked = '2026-11-30T14:00:00Z';
const full = {
  id: '11111111111140008000000000000001',
  phase: 'prod',
  started: '2026-11-30T13:00:00Z',
  settings: 'Micro W=1,2,4,8 / Macro full, simulation + native-only',
  steps: 16,
  active: true,
  workers: [
    {
      system: 'Dolt',
      done: 16,
      status: 'Finished',
      publication: 'Awaiting import',
    },
    {
      system: 'SeekDB',
      done: 4,
      status: 'Running S1 Agentic RL environment (simulation)',
      publication: 'Not yet',
    },
  ],
};
const micro = {
  id: '22222222222240008000000000000002',
  phase: 'prod',
  started: '2026-11-29T13:00:00Z',
  settings: 'Micro W=1',
  steps: 1,
  active: false,
  workers: [
    {
      system: 'Dolt',
      done: null,
      status: 'Stopped',
      publication: 'Not published',
    },
  ],
};
const smoke = {
  ...micro,
  id: '33333333333340008000000000000003',
  phase: 'alpha',
};

test('shows only production batches and one database table for the selected batch', async ({
  page,
}) => {
  await page.route('**/data.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()).replace(
        '"phase": "local"',
        '"phase": "alpha"',
      ),
    });
  });
  await page.route('**/progress.json', (route) =>
    route.fulfill({ json: { checked, batches: [smoke, full, micro] } }),
  );
  await page.goto('/');
  await page
    .getByRole('navigation', { name: 'Main navigation', exact: true })
    .getByRole('link', { name: 'Progress' })
    .click();
  await expect(page).toHaveURL(/#progress$/);
  const batches = page.getByRole('table', { name: 'Batches' });
  await expect(batches.getByRole('button')).toHaveCount(2);
  await expect(batches).not.toContainText(smoke.id.slice(0, 12));
  await expect(page.locator('body')).not.toContainText(/\b(alpha|prod)\b/i);
  await expect(
    batches.getByRole('button', { name: /111111111111/ }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(full.settings)).toBeVisible();
  await expect(
    page.getByRole('progressbar', { name: 'SeekDB steps finished' }),
  ).toHaveAttribute('value', '4');
  await expect(page.getByRole('row', { name: /Dolt/ })).toContainText(
    'Awaiting import',
  );
  await expect(page.getByRole('row', { name: /SeekDB/ })).toContainText(
    'Not yet',
  );
  await expect(page.getByRole('row', { name: /SeekDB/ })).toContainText('25%');
  const earlier = batches.getByRole('button', { name: /222222222222/ });
  await earlier.focus();
  await earlier.press('Enter');
  await expect(earlier).toHaveAttribute('aria-pressed', 'true');
  const runs = page.getByRole('table', {
    name: /Database progress for batch 222222222222/,
  });
  await expect(page.getByText(micro.settings, { exact: true })).toBeVisible();
  await expect(runs.getByRole('row')).toHaveCount(2);
  await expect(runs.getByRole('row', { name: /Dolt/ })).toContainText(
    'Stopped',
  );
  await expect(runs).toContainText('Unknown');
  await expect(runs).toContainText('Not published');
  await expect(runs.getByRole('progressbar')).toHaveCount(0);
});

test('keeps the selected batch on refresh and falls back if it leaves the report', async ({
  page,
}) => {
  await page.clock.install();
  let batches = [full, micro];
  await page.route('**/progress.json', (route) =>
    route.fulfill({ json: { checked, batches } }),
  );
  await page.goto('/#progress');
  const earlier = page.getByRole('button', { name: /222222222222/ });
  await earlier.click();
  batches = [micro, full];
  await page.clock.fastForward(60_000);
  await expect(
    page.getByRole('table', { name: 'Batches' }).getByRole('button').first(),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(earlier).toHaveAttribute('aria-pressed', 'true');
  batches = [full];
  await page.clock.fastForward(60_000);
  await expect(
    page.getByRole('button', { name: /111111111111/ }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('progressbar', { name: 'SeekDB steps finished' }),
  ).toBeVisible();
});

test('an alpha-only report shows the empty state without any database rows', async ({
  page,
}) => {
  await page.route('**/progress.json', (route) =>
    route.fulfill({ json: { checked, batches: [smoke] } }),
  );
  await page.goto('/#progress');
  await expect(page.getByText('No benchmark batches recorded.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('a missing report does not claim that no benchmarks are running', async ({
  page,
}) => {
  await page.route('**/progress.json', (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.goto('/#progress');
  await expect(page.getByRole('status')).toContainText('Status unavailable');
  await expect(
    page.getByText('No benchmark batches recorded.'),
  ).not.toBeVisible();
});
