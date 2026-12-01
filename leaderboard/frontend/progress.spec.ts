import { expect, test, type Route } from '@playwright/test';

const checked = '2026-11-30T14:00:00Z';
const full = {
  id: '11111111111140008000000000000001',
  phase: 'prod',
  started: '2026-11-30T13:00:00Z',
  settings:
    'Microbenchmark W=1,2,4,8 / Macrobenchmark Standard workload, Simulation enabled + Native only',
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

test('shows the branded startup screen until the app runs and reports a failed bundle', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const bundles: Route[] = [];
  await page.route('**/js/leaderboard.js*', (route) => {
    bundles.push(route);
  });
  await page.goto('/', { waitUntil: 'commit' });
  const loading = page.getByRole('status');
  await expect(loading).toContainText('BranchBench2.');
  await expect(loading).toContainText('Loading leaderboard');
  await expect(loading.locator('use')).toHaveCSS('animation-name', 'none');
  await expect.poll(() => bundles.length).toBe(1);
  await bundles[0].abort();
  await expect(page.getByRole('alert')).toContainText('Reload the page');
  await expect(loading).not.toBeVisible();
  await page.unroute('**/js/leaderboard.js*');
  await page.reload();
  await expect(
    page.getByRole('link', { name: 'BranchBench2 home' }),
  ).toBeVisible();
  await expect(page.getByText('Loading leaderboard…')).not.toBeVisible();
  await expect(page.getByRole('alert')).not.toBeVisible();
});

test('animates the existing refresh without hiding results or changing the observation time', async ({
  page,
}) => {
  await page.clock.install();
  const reports: Route[] = [];
  await page.route('**/progress.json', (route) => {
    reports.push(route);
  });
  await page.goto('/#progress');
  const loading = page
    .getByRole('status')
    .filter({ hasText: 'Loading progress' });
  await expect(loading).toContainText('BranchBench2.');
  await expect(loading.locator('use')).toHaveCSS(
    'animation-name',
    'branch-trace',
  );
  await expect.poll(() => reports.length).toBe(1);
  await reports[0].fulfill({ json: { checked, batches: [full, micro] } });
  const stamp = page.locator('.progress-checked');
  const arrows = stamp.locator('svg');
  await expect(stamp).toHaveAttribute('aria-busy', 'false');
  await expect(arrows).toBeVisible();
  await expect(arrows).toHaveCSS('animation-name', 'none');
  await page.getByRole('button', { name: /222222222222/ }).click();
  await page.clock.fastForward(60_000);
  await expect.poll(() => reports.length).toBe(2);
  await expect(stamp).toHaveAttribute('aria-busy', 'true');
  await expect(arrows).toHaveCSS('animation-name', 'refresh-turn');
  await expect(loading).not.toBeVisible();
  await expect(
    page.getByRole('table', {
      name: /Database progress for batch 222222222222/,
    }),
  ).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(arrows).toHaveCSS('animation-name', 'none');
  await page.clock.fastForward(120_000);
  expect(reports).toHaveLength(2);
  await reports[1].fulfill({ status: 503 });
  await expect(stamp).toHaveAttribute('aria-busy', 'false');
  await expect(stamp.locator('time')).toHaveAttribute('datetime', checked);
  await expect(page.getByRole('status')).toContainText(
    'Showing the last report.',
  );
});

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
