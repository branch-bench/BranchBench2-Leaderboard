import { expect, test } from '@playwright/test';

test('opens Progress from the live navigation and distinguishes measurement from publication', async ({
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
    route.fulfill({
      json: {
        checked: '2026-11-30T14:00:00Z',
        batches: [
          {
            id: '00000000000040008000000000000001',
            phase: 'prod',
            started: '2026-11-30T13:00:00Z',
            settings: 'Micro W=1,2,4,8 / Macro full, simulation + native-only',
            steps: 16,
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
          },
        ],
      },
    }),
  );
  await page.goto('/');
  await page
    .getByRole('navigation', { name: 'Main navigation', exact: true })
    .getByRole('link', { name: 'Progress' })
    .click();
  await expect(page).toHaveURL(/#progress$/);
  await expect(
    page.getByRole('progressbar', { name: 'SeekDB steps finished' }),
  ).toHaveAttribute('value', '4');
  await expect(page.getByRole('row', { name: /Dolt/ })).toContainText(
    'Awaiting import',
  );
  await expect(page.getByRole('row', { name: /SeekDB/ })).toContainText(
    'Not yet',
  );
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
    page.getByText('No manual benchmark runs recorded.'),
  ).not.toBeVisible();
});
