import { expect, test } from '@playwright/test';

test('the wizard reviews a server script and launches only that exact script after a click', async ({
  page,
}) => {
  const launched: unknown[] = [];
  await page.route('**/api/preview', async (route) => {
    const config: unknown = route.request().postDataJSON();
    await route.fulfill({
      json: {
        script: `# server-reviewed\n${JSON.stringify(config)}`,
        can_launch: true,
      },
    });
  });
  await page.route('**/api/run', async (route) => {
    launched.push(route.request().postDataJSON());
    await route.fulfill({
      json: { message: 'Opened the reviewed benchmark.' },
    });
  });
  await page.goto('/run.html#agent-workflows');
  await expect(page.locator('#mode-title')).toHaveText('Action');
  await expect(page.locator('#macro-section')).toContainText(
    'Ranked Prod campaigns run Full.',
  );
  await expect(page.locator('#macro-section')).toContainText('Quick (mini)');
  await expect(page.locator('#suite-macro')).toBeChecked();
  await expect(page.locator('#preset-mini')).toBeChecked();
  const launch = page.getByRole('button', { name: 'Run in Terminal' });
  await expect(launch).toBeDisabled();
  await page
    .getByLabel('Machine name', { exact: false })
    .fill('review-machine');
  await expect(launch).toBeEnabled();
  const script = await page.locator('#run-command').textContent();
  expect(script).toContain('# server-reviewed');
  expect(launched).toHaveLength(0);
  await launch.click();
  await expect(page.locator('#launch-status')).toHaveText(
    'Opened the reviewed benchmark.',
  );
  expect(launched).toEqual([
    {
      systems: ['dolt_mysql'],
      machine: 'review-machine',
      suite: 'macro',
      preset: 'mini',
      script,
    },
  ]);
  await expect(
    page.getByRole('button', { name: 'Opened in Terminal' }),
  ).toBeDisabled();
});

test('an obsolete preview cannot replace the script for the current settings', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const nativeFetch = window.fetch;
    window.fetch = (input, init) => {
      if (input !== '/api/preview') return nativeFetch(input, init);
      const body: unknown =
        typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      const machine =
        typeof body === 'object' && body !== null && 'machine' in body
          ? String(body.machine)
          : '';
      return new Promise<Response>((resolve) => {
        window.setTimeout(
          () =>
            resolve(
              new Response(
                JSON.stringify({
                  script: `# reviewed ${machine}`,
                  can_launch: true,
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            ),
          machine === 'old-machine' ? 900 : 10,
        );
      });
    };
  });
  await page.goto('/run.html#agent-workflows');
  const machine = page.locator('#machine');
  await machine.fill('old-machine');
  await page.waitForTimeout(250);
  await machine.fill('new-machine');
  await expect(page.locator('#run-command')).toHaveText(
    '# reviewed new-machine',
  );
  await page.waitForTimeout(1000);
  await expect(page.locator('#run-command')).toHaveText(
    '# reviewed new-machine',
  );
  await expect(
    page.getByRole('button', { name: 'Run in Terminal' }),
  ).toBeEnabled();
});

test('submission mode creates an engine scaffold without enabling local launch', async ({
  page,
}) => {
  await page.goto('/run.html');
  await page.locator('#mode-submit').check();
  await expect(page.locator('#custom-db-section')).toContainText(
    'current automated AWS alpha workflow runs Quick (mini) smoke checks',
  );
  await expect(page.locator('#custom-db-section')).toContainText(
    'Table 3 Full configuration in both Native only and Simulation enabled modes',
  );
  await page.locator('#custom-name').fill('AcmeDB');
  await page.locator('#custom-slug').fill('acmedb');
  await expect(page.locator('#run-command')).toContainText(
    'dblib/systems/acmedb/adapter.py',
  );
  await expect(page.locator('#run-command')).toContainText(
    '"system": "AcmeDB"',
  );
  await expect(page.locator('#machine')).toBeDisabled();
  await expect(page.locator('#copy-command')).toBeEnabled();
  await expect(
    page.getByRole('button', { name: 'Run in Terminal' }),
  ).toHaveCount(0);
  await page.locator('#custom-slug').fill('bad-slug!');
  await expect(page.locator('#copy-command')).toBeDisabled();
  await expect(page.locator('#launch-status')).toHaveAttribute(
    'data-state',
    'error',
  );
});

test('the microbenchmark script uses the branch-operation runner without sending a connector launch request', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/')) requests.push(req.url());
  });
  await page.goto('/run.html#microbench');
  await page.locator('#machine').fill('paper-run');
  for (const scale of [1, 2, 4, 8])
    await expect(page.locator('#run-command')).toContainText(
      `leaderboard.verbs dolt_mysql --scale ${scale} --machine 'paper-run'`,
    );
  await expect(page.locator('#run-benchmark')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Copy script' })).toBeEnabled();
  expect(requests).toEqual([]);
});
