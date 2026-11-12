import { expect, test, type Page } from '@playwright/test';
import { runInNewContext } from 'node:vm';
import type { MacroRecord } from './types';

interface MacroFixture {
  readonly macroSuite: {
    readonly scenarios: Readonly<Record<string, string>>;
    readonly suite: string;
  };
  readonly macroCampaigns: readonly MacroRecord[];
  readonly macroExcluded: readonly unknown[];
}

async function useFixture(
  page: Page,
  change: (fixture: MacroFixture) => MacroFixture,
) {
  await page.route('**/macro-data.js*', async (route) => {
    const response = await route.fetch(),
      body = await response.text();
    const fixture = runInNewContext(
      `${body}\n({macroSuite, macroCampaigns, macroExcluded})`,
    ) as MacroFixture;
    const updated = change(fixture);
    await route.fulfill({
      response,
      body: Object.entries(updated)
        .map(([name, value]) => `const ${name} = ${JSON.stringify(value)};`)
        .join('\n'),
    });
  });
}

test('history selection replaces one campaign and restores the selected run from its URL', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const source =
      fixture.macroCampaigns.find((campaign) => campaign.demo) ??
      fixture.macroCampaigns[0]!;
    return {
      ...fixture,
      macroCampaigns: [
        {
          ...source,
          campaign_id: 'newer-run',
          started: '2026-11-11T12:00:00+00:00',
        },
        {
          ...source,
          campaign_id: 'older-run',
          started: '2026-11-10T12:00:00+00:00',
        },
      ],
    };
  });
  await page.goto('/#agent-workflows');
  await expect(page.locator('#macro-groups tbody tr')).toHaveCount(1);
  await page.locator('#macro-groups .details-button').click();
  const old = page.getByRole('button', { name: /2026-11-10 12:00/ });
  await expect(old).toHaveAttribute('aria-pressed', 'false');
  await old.click();
  await expect(page).toHaveURL(/campaign=older-run/);
  await expect(page.locator('#run-subtitle')).toContainText('2026-11-10');
  await expect(
    page.getByRole('button', { name: /2026-11-10 12:00/ }),
  ).toHaveAttribute('aria-pressed', 'true');
  await page
    .getByRole('button', { name: 'Close details', exact: true })
    .click();
  await expect(page.locator('#macro-groups .details-button')).toBeFocused();
  await page.reload();
  await expect(page.locator('#macro-groups tbody tr')).toHaveCount(1);
  await expect(page.locator('#macro-groups tbody tr')).toContainText(
    '2026-11-10',
  );
});

test('partial attempt evidence stays unranked and closing restores the source cell', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const source =
      fixture.macroCampaigns.find((campaign) => campaign.demo) ??
      fixture.macroCampaigns[0]!;
    return {
      ...fixture,
      macroCampaigns: [
        {
          ...source,
          attempts: {
            ...source.attempts,
            rl_env: {
              ...source.attempts.rl_env!,
              outcome: {
                status: 'timed_out',
                reasons: ['Deadline reached'],
                elapsed_sec: 73.5,
                setup_sec: 2,
                completion_sec: null,
              },
            },
          },
        },
      ],
    };
  });
  await page.goto('/#agent-workflows');
  const cell = page.locator('#macro-groups .cell-inspect').first();
  await expect(cell).toContainText('Timed out');
  await expect(cell.locator('..')).not.toHaveAttribute('data-heat');
  await cell.click();
  await expect(page.locator('#run-body .selected-result')).toContainText(
    'Not ranked',
  );
  await expect(page.locator('#run-body .selected-result')).toContainText(
    'Deadline reached',
  );
  await expect(page.locator('#run-body .selected-result')).toContainText(
    'Partial elapsed 73.500s, not a completion time',
  );
  await expect(page.locator('#close-run')).toBeFocused();
  await page.locator('#run-body').evaluate((element) => {
    element.scrollTop = 500;
  });
  await page
    .getByRole('button', { name: 'Close details', exact: true })
    .click();
  await expect(cell).toBeFocused();
  await cell.click();
  await expect
    .poll(() =>
      page.locator('#run-body').evaluate((element) => element.scrollTop),
    )
    .toBe(0);
});

test('workflow previews support keyboard and touch and stop after close', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = Object.assign(window, { previewDraws: 0 });
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.closest('#workflow-preview')) state.previewDraws += 1;
      clear.apply(this, args);
    };
  });
  await page.goto('/#agent-workflows');
  const header = page.locator('#macro-groups th').filter({
    has: page.getByRole('button', {
      name: 'Preview Agentic RL environment',
      exact: true,
    }),
  });
  await header.locator('.sort-button').focus();
  await expect(page.locator('#workflow-preview')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#workflow-preview')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole('button', {
      name: 'Preview Agentic RL environment',
      exact: true,
    })
    .click();
  await expect(
    page.getByRole('button', { name: 'Close workflow preview', exact: true }),
  ).toBeFocused();
  await expect(page.locator('#workflow-preview canvas')).toBeVisible();
  await page
    .getByRole('button', { name: 'Close workflow preview', exact: true })
    .click();
  await expect(page.locator('#workflow-preview')).toHaveCount(0);
  const draws = await page.evaluate(() => {
    const value: unknown = Reflect.get(window, 'previewDraws');
    return typeof value === 'number' ? value : -1;
  });
  await page.waitForTimeout(120);
  expect(
    await page.evaluate(() => {
      const value: unknown = Reflect.get(window, 'previewDraws');
      return typeof value === 'number' ? value : -1;
    }),
  ).toBe(draws);
});

test('reduced motion shows a stable final workflow frame', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#agent-workflows');
  await page
    .getByRole('button', {
      name: 'Preview Agentic RL environment',
      exact: true,
    })
    .click();
  const canvas = page.locator('#workflow-preview canvas');
  await expect(canvas).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const frame = await canvas.evaluate((element) =>
    (element as HTMLCanvasElement).toDataURL(),
  );
  await page.waitForTimeout(120);
  expect(
    await canvas.evaluate((element) =>
      (element as HTMLCanvasElement).toDataURL(),
    ),
  ).toBe(frame);
  await page
    .getByRole('button', { name: 'Close workflow preview', exact: true })
    .click();
  await expect(page.locator('#workflow-preview')).toHaveCount(0);
});

test('new upstream workflows keep their names and have no invented diagrams', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const source =
        fixture.macroCampaigns.find((campaign) => campaign.demo) ??
        fixture.macroCampaigns[0]!,
      extra = {
        s7_new: 'S7 New scenario',
        s8_new: 'S8 Another',
        s9_new: 'S9 Third',
      };
    return {
      ...fixture,
      macroSuite: {
        ...fixture.macroSuite,
        scenarios: { ...fixture.macroSuite.scenarios, ...extra },
      },
      macroCampaigns: [
        {
          ...source,
          attempts: {
            ...source.attempts,
            ...Object.fromEntries(
              Object.keys(extra).map((key) => [key, source.attempts.rl_env]),
            ),
          },
        },
      ],
    };
  });
  await page.goto('/#workflows?workflow=s8_new');
  await expect(page.locator('#selectors-workflow button')).toHaveCount(9);
  await expect(page.locator('#workflow-name')).toHaveText('S8 Another');
  await expect(page.locator('#workflow-scene .diagram-missing')).toHaveText(
    'Diagram not available. See the attempt details.',
  );
  await expect(page.locator('#workflow-scene canvas')).toHaveCount(0);
  await expect(page.locator('#workflow-caption')).toBeHidden();
  await expect(page.locator('#workflow-ops-block')).toBeHidden();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(page.locator('#macro-groups thead th')).toHaveCount(13);
  await expect(page.locator('#macro-groups .done-count')).toHaveText('9 / 9');
});

test('region search keeps the matrix, count, and workflow analysis on the same records', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const source =
      fixture.macroCampaigns.find((campaign) => campaign.demo) ??
      fixture.macroCampaigns[0]!;
    return {
      ...fixture,
      macroCampaigns: [
        {
          ...source,
          system: 'Region Only',
          folder: 'region-only',
          campaign_id: 'matching-region',
          region: 'region-only-marker',
        },
        {
          ...source,
          system: 'Other System',
          folder: 'other-system',
          campaign_id: 'other-region',
          region: 'other-region-marker',
        },
      ],
    };
  });
  await page.goto('/#agent-workflows');
  await page
    .getByRole('searchbox', { name: 'Search systems and configurations' })
    .fill('region-only-marker');
  await expect(page.locator('#macro-groups tbody tr')).toHaveCount(1);
  await expect(page.locator('#macro-groups tbody tr')).toContainText(
    'Region Only',
  );
  await expect(page.locator('#macro-groups .group-count')).toContainText(
    '1 of 2 systems',
  );
  for (const chart of await page
    .locator('#analysis-charts .workflow-chart')
    .all()) {
    await expect(chart.locator('.analysis-row')).toHaveCount(1);
    await expect(chart.locator('.analysis-system')).toHaveText('Region Only');
  }
});

test('presentation sorting names the displayed order and retains the benchmark rank', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  await page
    .getByRole('button', {
      name: 'Sort by Version, fastest first',
      exact: true,
    })
    .click();
  await expect(page.locator('#macro-groups .group-count')).toContainText(
    'sorted by Version · rank: Agentic RL environment',
  );
  await page
    .getByRole('button', {
      name: 'Sort by Operations agent, fastest first',
      exact: true,
    })
    .click();
  await expect(page.locator('#macro-groups .group-count')).toContainText(
    'ranked by Operations agent · lower is better',
  );
  await expect(page.locator('#macro-groups .group-count')).not.toContainText(
    'sorted by Version',
  );
});
