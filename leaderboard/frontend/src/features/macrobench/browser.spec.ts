import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  installDataOpsFixture,
  installMacroFixture,
  macroArchiveFixture,
  macroFixture,
  replaceMacroFixture,
  type MacroFixture,
} from '../../../browser-fixtures';

async function useFixture(
  page: Page,
  change: (fixture: MacroFixture) => MacroFixture,
) {
  await replaceMacroFixture(page, change(macroFixture));
}

test.beforeEach(async ({ page }) => installMacroFixture(page));

/** Waits until every animation under the element has finished or been cancelled. */
const settle = (locator: Locator) =>
  locator.evaluate(async (element) => {
    await Promise.allSettled(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished),
    );
  });

/** Counts the animations under the element that are still playing. */
const playing = (locator: Locator) =>
  locator.evaluate(
    (element) =>
      element
        .getAnimations({ subtree: true })
        .filter((animation) => animation.playState === 'running').length,
  );

test('history selection replaces one campaign and restores the selected run from its URL', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const source = fixture.macroCampaigns[0]!;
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
  const rows = page.locator('#macro-table tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute('data-id', 'newer-run');
  await page.locator('#cell-newer-run-rl_env').click();
  const panel = page.locator('.ev-drawer');
  await panel
    .getByText('Other runs on this machine (2)', { exact: true })
    .click();
  const old = page.getByRole('button', { name: /2026-11-10 12:00/ });
  await expect(old).toHaveAttribute('aria-pressed', 'false');
  await old.click();
  await expect(page).toHaveURL(/campaign=older-run/);
  await expect(panel.locator('.ev-prov')).toContainText('2026-11-10');
  await expect(rows).toHaveAttribute('data-id', 'older-run');
  await expect(page.locator('#run-dialog')).toBeHidden();
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('#cell-older-run-rl_env')).toBeFocused();
  await page.reload();
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute('data-id', 'older-run');
  await expect(page.locator('#macro-updated')).toHaveText(
    'Last run 2026-11-10.',
  );
});

test('partial attempt evidence stays unranked and closing restores the source cell', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const source = fixture.macroCampaigns[0]!;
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
  const cell = page.locator('#macro-table button.cell').first();
  await expect(cell).toContainText('Timed out');
  await expect(cell).toContainText('✗');
  await expect(cell.locator('svg')).toHaveCount(0);
  await expect(cell.locator('..')).toHaveClass(/\bna\b/);
  await expect(cell.locator('..')).not.toHaveClass(/\bh[1-5]\b/);
  await cell.click();
  const panel = page.locator('.ev-drawer');
  await expect(panel).toBeVisible();
  await expect(page.locator('#ev-title')).toBeFocused();
  await expect(panel.locator('.stepper .pos')).toHaveText('1 of 1');
  const reading = panel.locator('.reading');
  await expect(reading).toContainText('Timed out');
  await expect(reading).toContainText('Deadline reached');
  await expect(reading).toContainText('✗');
  await expect(panel.locator('.facts')).toContainText(
    'Wall-clock elapsed, partial',
  );
  await expect(panel.locator('.facts')).toContainText('73.50 s');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(cell).toBeFocused();
  await cell.click();
  await panel.getByText('Attempt details', { exact: true }).click();
  const result = panel.locator('.compact-result');
  await expect(result).toContainText('Not ranked');
  await expect(result).toContainText('Deadline reached');
  await expect(result).toContainText('Partial elapsed 73.50s, not a full run');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(cell).toBeFocused();
});

test('Escape closes the integrated evidence panel', async ({ page }) => {
  await page.goto('/#agent-workflows');
  const cell = page
    .locator('#macro-table tbody tr')
    .nth(1)
    .locator('button.cell')
    .first();
  const panel = page.locator('.ev-drawer');
  await cell.click();
  await expect(
    panel.getByText('Attempt details', { exact: true }),
  ).toBeVisible();
  await expect(panel.locator('#open-record')).toHaveCount(0);
  await expect(page.locator('#run-dialog')).toBeHidden();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(cell).toBeFocused();
});

test('the paired panel draws the sorted workflow, replays it and steps through workflows by keyboard', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  const panel = page.locator('.pair'),
    diagram = panel.locator('figure.diagram'),
    position = panel.locator('.stepper .pos'),
    next = panel.getByRole('button', { name: 'Next workflow' });
  await expect(page.locator('#p-title')).toHaveText('Agentic RL environment');
  await expect(position).toHaveText('1 of 6');
  await expect(
    panel.getByRole('button', { name: 'Previous workflow' }),
  ).toBeDisabled();
  await expect(diagram.getByRole('img')).toHaveAccessibleName(
    'Agentic RL environment',
  );
  await expect(diagram.locator('.fig-foot > span')).toHaveCount(0);
  await expect(diagram.locator('.fig-foot')).toHaveClass(/\bcontrols-only\b/);
  await expect(panel.locator('.workflow-config')).toHaveCount(0);
  await expect(panel.locator('.workflow-operation-summary')).toHaveText(
    'It generates T tasks, each in a separate branch, and initializes the branch with injected errors. The task’s branches are then deleted.',
  );
  await expect(panel.locator('.workflow-steps > li')).toHaveCount(0);
  await expect(panel.locator('.best-rank')).toHaveText('1st place');
  await expect(
    panel.getByRole('button', { name: 'View evidence' }),
  ).toBeVisible();
  await expect(panel.locator('.best-note')).toHaveCount(0);
  await expect(diagram.locator('.node-read')).toHaveCount(3);
  await expect(diagram.locator('.deleted')).toHaveCount(1);
  await expect(diagram.locator('.seg').first()).toHaveAttribute(
    'd',
    'M20 82H64',
  );
  await expect(diagram.getByText('⋮', { exact: true })).toHaveCSS(
    'font-size',
    '20px',
  );
  await expect(diagram.locator('.diagram-progress')).toHaveText(
    /Frame \d+ of \d+/,
  );
  await expect(diagram).toHaveClass(/\bplay\b/);
  await settle(diagram);
  expect(await playing(diagram)).toBe(0);
  await diagram.getByRole('button', { name: 'Replay' }).click();
  expect(await playing(diagram)).toBeGreaterThan(0);

  await next.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#p-title')).toHaveText('Agent context management');
  await expect(position).toHaveText('2 of 6');
  await expect(page.locator('#macro-table th.plate')).toContainText(
    'Agent context management',
  );
  await expect(diagram.getByText('rebase onto A')).toBeVisible();
  await expect(page).toHaveURL(/workflow=context_mgmt/);
  // The stepper keeps focus on its arrow, so the keyboard can go on stepping.
  await expect(next).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('3 of 6');
  await expect(diagram.locator('.conflict')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('4 of 6');
  await expect(diagram.getByText('dev phase')).toBeVisible();
  await expect(diagram.locator('.seg.heavy')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('5 of 6');
  await expect(diagram.getByText('incident', { exact: true })).toBeVisible();
  await expect(diagram.getByText('head', { exact: true })).toBeVisible();
  await expect(diagram.locator('.seg.dot')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('6 of 6');
  await expect(
    diagram.getByText('high-volume writes, × after merge'),
  ).toBeVisible();
  for (let expected = 5; expected >= 1; expected -= 1) {
    await page.keyboard.press('ArrowLeft');
    await expect(position).toHaveText(`${expected} of 6`);
  }
  await expect(position).toHaveText('1 of 6');
  await expect(page.locator('#p-title')).toHaveText('Agentic RL environment');
  await expect(next).toBeFocused();
});

test('the workflows page uses the detailed branch shape and scenario procedure', async ({
  page,
}) => {
  await page.goto('/#workflows?workflow=rl_env');
  await expect(page.locator('#leaderboard-title')).toHaveText('Six scenarios');
  await expect(page.locator('#workflow-caption')).toHaveText(
    'This scenario stresses bursty branch creation and deletion, and isolation across large numbers of related branches.',
  );
  const stage = page.locator('.explorer-stage'),
    diagram = stage.locator('figure.diagram');
  await expect(diagram.locator('.fig-foot > span')).toHaveText(
    'Example branch shapes for the six scenarios. Each panel shows a small instance of the scenario’s branch history; the default driver settings control its scale. Thick edges mark heavy read or write traffic.',
  );
  await expect(diagram.locator('.node-read')).toHaveCount(6);
  await expect(diagram.locator('.deleted')).toHaveCount(1);
  const progress = diagram.locator('.diagram-progress');
  await expect(progress).toHaveText(/Frame \d+ of \d+/);
  await diagram.getByRole('button', { name: 'Replay' }).click();
  await expect(progress).toHaveText(/Frame 1 of \d+/);
  await expect
    .poll(async () => (await progress.textContent()) ?? '', { timeout: 2000 })
    .not.toMatch(/^Frame 1 of/);
  await expect(stage.locator('.workflow-detail-steps > li')).toHaveText([
    'It generates T tasks, each in a separate branch, and initializes the branch with injected errors.',
    'The agent in each branch executes tree-based exploration to generate G rollouts, each with a total of S steps from root t_i to the leaf.',
    'Each task then computes diffs between its G leaves and the initial state t_i, and performs a cross-branch query across all G leaves within its group to compute GRPO rewards.',
    'The task’s branches are then deleted.',
  ]);
  await expect(diagram.locator('.diagram-legend')).toBeVisible();
  const swatches = diagram.locator('.diagram-legend .legend-swatch');
  const swatchCount = await swatches.count();
  expect(swatchCount).toBeGreaterThan(0);
  for (let i = 0; i < swatchCount; i += 1) {
    const box = await swatches.nth(i).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeLessThanOrEqual(24);
    expect(box!.height).toBeLessThanOrEqual(16);
  }
  await expect(diagram.locator('.diagram-legend')).toContainText(
    'starting state',
  );
  await expect(diagram.locator('.diagram-legend')).toContainText('conflict');
  await expect(diagram.locator('.diagram-legend')).toContainText('deleted');
  await expect(diagram.locator('.diagram-legend')).not.toContainText(
    '! conflict',
  );
  await expect(diagram.locator('.diagram-legend')).not.toContainText(
    '× deleted',
  );
  await expect(stage.getByRole('heading', { name: 'Example' })).toBeVisible();
  await expect(stage.locator('.stage-explanation')).toContainText(
    'The retailer trains an operations agent using Group Relative Policy Optimization (GRPO) to repair database errors (e.g., inconsistent inventory).',
  );
  await expect(
    stage.getByRole('heading', {
      name: 'Standard driver settings (W = 1, branch and data intensities = 1)',
    }),
  ).toBeVisible();
  await expect(stage.locator('.driver-settings')).toContainText(
    '16 tasks × 16 rollouts (one branch each)',
  );
  await expect(stage.locator('.driver-settings')).toContainText(
    'Per rollout: 30 exec() steps; per step: 4 reads + 4 writes + 10% probability of schema change',
  );
  await expect(stage.locator('.driver-terms')).toContainText(
    'A data operation exec(O, S) that executes an ordered list O of queries, transactions, data mutations, or schema changes against state references S',
  );
  await expect(stage.locator('.driver-terms')).toContainText('default W = 1');
  await expect(stage.locator('.driver-terms')).not.toContainText('Rollouts');

  await page.locator('#workflow-context_mgmt').click();
  await expect(stage.locator('.workflow-detail-steps > li')).toHaveCount(3);
  await expect(
    diagram.getByText('later interactions', { exact: true }),
  ).toHaveCount(0);
  await page.locator('#workflow-multi_agent').click();
  await expect(
    diagram.getByText('resolution strategy', { exact: true }),
  ).toHaveCount(0);
});

test('the workflow diagram leads the panel and the table controls stay with the table', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  await expect(page.locator('#leaderboard-title')).toHaveText(
    'Is your database really agent-ready?',
  );
  await expect(page.locator('#page-description')).toHaveText(
    'AI agents branch, rewind, and merge state at machine speed. BranchBench2 tests databases across six end-to-end agent scenarios and eight branch operations, measuring wall-clock time, worker time, correctness, and storage.',
  );
  await expect(page.locator('#leaderboard-title')).toHaveCSS(
    'font-size',
    '32px',
  );
  const heading = page.locator('#macro-view > .t-head'),
    panel = page.locator('.pair'),
    table = page.locator('#macro-view > .tbl'),
    tableTools = table.locator('.table-tools'),
    resultTable = page.locator('#macro-table');
  await expect(
    page.locator('.workspace-heading #hardware-controls'),
  ).toHaveCount(0);
  await expect(page.locator('.tools #hardware-controls')).toHaveCount(1);
  await expect(table.locator('#matrix-search')).toHaveCount(1);
  await expect(table.locator('#matrix-filter-toggle')).toHaveCount(1);
  await expect(table.locator('.table-caption')).toHaveText(
    'Wall-clock time in seconds, excluding setup. Only correct runs receive a rank.',
  );
  const bounds = async () => {
    const [head, pair, tbl] = await Promise.all([
      heading.boundingBox(),
      panel.boundingBox(),
      table.boundingBox(),
    ]);
    expect(head).not.toBeNull();
    expect(pair).not.toBeNull();
    expect(tbl).not.toBeNull();
    return { head: head!, pair: pair!, tbl: tbl! };
  };

  for (const width of [1440, 1280, 1050, 840]) {
    await page.setViewportSize({ width, height: 800 });
    const compact = await bounds();
    expect(compact.pair.y).toBeGreaterThanOrEqual(
      compact.head.y + compact.head.height,
    );
    expect(compact.pair.y).toBeLessThan(compact.tbl.y);
    expect(compact.pair.y + compact.pair.height).toBeLessThanOrEqual(
      compact.tbl.y,
    );
    expect(Math.abs(compact.pair.x - compact.head.x)).toBeLessThan(2);
    expect(Math.abs(compact.pair.width - compact.head.width)).toBeLessThan(2);
    const diagram = panel.locator('figure.diagram'),
      method = panel.locator('.workflow-method'),
      best = panel.locator('.best'),
      title = panel.locator('.p-top'),
      actions = panel.locator('.actions'),
      stepper = actions.locator('.stepper'),
      rankAction = actions.locator('.rank-action');
    await expect(diagram).toBeVisible();
    await expect(panel.locator('.workflow-summary')).toHaveCount(1);
    await expect(panel.locator('.workflow-copy')).toHaveCount(1);
    await expect(panel.locator('.workflow-result')).toHaveCount(1);
    await expect(panel.locator('.p-top .stepper')).toHaveCount(0);
    await expect(stepper).toHaveCount(1);
    const [
      drawing,
      procedure,
      measurement,
      panelTitle,
      panelActions,
      panelStepper,
      ranking,
      controls,
      results,
    ] = await Promise.all([
      diagram.boundingBox(),
      method.boundingBox(),
      best.boundingBox(),
      title.boundingBox(),
      actions.boundingBox(),
      stepper.boundingBox(),
      rankAction.boundingBox(),
      tableTools.boundingBox(),
      resultTable.boundingBox(),
    ]);
    expect(drawing).not.toBeNull();
    expect(procedure).not.toBeNull();
    expect(measurement).not.toBeNull();
    expect(panelTitle).not.toBeNull();
    expect(panelActions).not.toBeNull();
    expect(panelStepper).not.toBeNull();
    expect(ranking).not.toBeNull();
    expect(controls).not.toBeNull();
    expect(results).not.toBeNull();
    await expect(panel.locator('.workflow-operation-summary')).toBeVisible();
    expect(drawing!.x).toBeLessThan(procedure!.x);
    expect(drawing!.x + drawing!.width).toBeLessThanOrEqual(panelTitle!.x);
    expect(panelActions!.x).toBeGreaterThan(drawing!.x);
    expect(procedure!.y - (panelTitle!.y + panelTitle!.height)).toBeGreaterThan(
      7,
    );
    expect(procedure!.y - (panelTitle!.y + panelTitle!.height)).toBeLessThan(
      33,
    );
    expect(drawing!.height).toBeLessThan(240);
    expect(compact.pair.height).toBeLessThan(380);
    if (width === 1440) {
      expect(Math.abs(drawing!.x - compact.pair.x - 64)).toBeLessThan(2);
      expect(Math.abs(drawing!.width - 384)).toBeLessThan(2);
    }
    expect(procedure!.x).toBeLessThan(measurement!.x);
    expect(Math.abs(panelTitle!.x - procedure!.x)).toBeLessThan(2);
    expect(Math.abs(panelActions!.x - measurement!.x)).toBeLessThan(2);
    if (width >= 1100) {
      expect(
        panelActions!.y - (measurement!.y + measurement!.height),
      ).toBeLessThan(24);
      expect(compact.pair.height).toBeLessThan(300);
      expect(ranking!.x).toBeGreaterThanOrEqual(
        panelStepper!.x + panelStepper!.width,
      );
      expect(ranking!.x - (panelStepper!.x + panelStepper!.width)).toBeLessThan(
        16,
      );
      expect(
        Math.abs(
          panelStepper!.y +
            panelStepper!.height / 2 -
            (ranking!.y + ranking!.height / 2),
        ),
      ).toBeLessThan(2);
    } else {
      expect(Math.abs(ranking!.x - panelActions!.x)).toBeLessThan(2);
      expect(ranking!.y).toBeGreaterThanOrEqual(
        panelStepper!.y + panelStepper!.height,
      );
      expect(
        ranking!.y - (panelStepper!.y + panelStepper!.height),
      ).toBeLessThan(16);
    }
    expect(ranking!.x + ranking!.width).toBeLessThanOrEqual(
      panelActions!.x + panelActions!.width + 1,
    );
    expect(controls!.y + controls!.height).toBeLessThanOrEqual(results!.y);
    expect(results!.y - (controls!.y + controls!.height)).toBeLessThan(4);
    await diagram.getByRole('button', { name: 'Replay' }).click();
    expect(await playing(diagram)).toBeGreaterThan(0);
    await expect(panel.locator('.ops-line')).toHaveCount(0);
  }
});

test('cell evidence steps through the ranking by keyboard and Escape returns to the stepped cell', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  const rows = page.locator('#macro-table tbody tr'),
    cell = (row: number) => rows.nth(row).locator('button.cell').first(),
    panel = page.locator('.ev-drawer'),
    position = panel.locator('.stepper .pos');
  await cell(1).click();
  await expect(panel).toBeVisible();
  await expect(page.locator('#ev-title')).toBeFocused();
  await expect(page.locator('#ev-title')).toHaveText(
    await rows.nth(1).locator('.nm').innerText(),
  );
  await expect(position).toHaveText('2 of 8');
  await expect(panel.locator('.reading')).toContainText('2nd of 8');
  await expect(
    panel.getByRole('link', { name: /Raw record JSON/ }),
  ).toHaveAttribute('href', /\.json$/);
  await expect(panel.locator('.pair-in > :last-child')).toHaveClass(
    /\bev-source\b/,
  );
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('3 of 8');
  await expect(page.locator('#ev-title')).toHaveText(
    await rows.nth(2).locator('.nm').innerText(),
  );
  await expect(cell(2)).toHaveClass(/\bsel\b/);
  // Focus stays inside the panel, so the arrows go on stepping.
  await expect(panel.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('4 of 8');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(cell(3)).toBeFocused();
});

test('desktop cell evidence opens as a wide modal overlay without squeezing the table and supports light-dismiss', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/#agent-workflows');
  const summary = page.locator('section.pair'),
    drawer = page.locator('dialog.ev-drawer'),
    table = page.locator('#macro-view > .tbl');
  const expectAbove = async () => {
    const [pair, results] = await Promise.all([
      summary.boundingBox(),
      table.boundingBox(),
    ]);
    expect(pair).not.toBeNull();
    expect(results).not.toBeNull();
    expect(Math.abs(pair!.x - results!.x)).toBeLessThan(2);
    expect(Math.abs(pair!.width - results!.width)).toBeLessThan(2);
    expect(pair!.y + pair!.height).toBeLessThanOrEqual(results!.y);
    return results!;
  };
  await expectAbove();
  const trigger = page
    .locator('#macro-table tbody tr')
    .nth(6)
    .locator('button.cell')
    .first();
  await trigger.scrollIntoViewIfNeeded();
  const before = (await table.boundingBox())!;
  await trigger.click();
  await expect(page.locator('dialog.ev-drawer:modal')).toHaveCount(1);
  await expect(drawer).toHaveCSS('position', 'fixed');
  await settle(drawer);
  const sidebar = (await drawer.boundingBox())!;
  expect(Math.abs(sidebar.x + sidebar.width - 1280)).toBeLessThan(2);
  expect(sidebar.y).toBe(0);
  expect(Math.abs(sidebar.height - 800)).toBeLessThan(2);
  expect(sidebar.width).toBeGreaterThanOrEqual(540);
  expect(sidebar.width).toBeLessThanOrEqual(672);
  // The table stays in place and keeps its full width behind the overlay instead of squeezing or jumping.
  const during = (await table.boundingBox())!;
  expect(Math.abs(during.x - before.x)).toBeLessThan(2);
  expect(Math.abs(during.y - before.y)).toBeLessThan(2);
  expect(Math.abs(during.width - before.width)).toBeLessThan(2);
  expect(during.x + during.width).toBeGreaterThan(sidebar.x);
  // Clicking the dimmed backdrop outside the drawer light-dismisses it and restores focus.
  await page.mouse.click(24, 240);
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expectAbove();
});

test('a measurement tooltip cannot follow its removed trigger to another suite', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  const cell = page.locator('#macro-table button.cell').first();
  await cell.focus();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await page.goto('/#microbench');
  await expect(page.locator('#micro-view')).toBeVisible();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});

test('a measurement tooltip can be hovered and dismissed with Escape', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  const cell = page.locator('#macro-table button.cell').first();
  await cell.hover();
  const tip = page.locator('main').getByRole('tooltip');
  await expect(tip).toBeVisible();
  await tip.hover();
  await expect(page.locator('.tip:hover')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
});

test('phone ranking shows elapsed seconds and recorded evidence', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/#ranking?workflow=rl_env');
  await expect(page.locator('#host-note')).toHaveClass(/sr-only/);
  const row = page.locator('.rank-t tbody tr').first(),
    seconds = row.locator('td.num').first();
  await expect(seconds).toHaveText('38.40');
  const box = (await seconds.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  await expect(page.locator('#ranking-view .ops-t')).toHaveCount(0);
  const opener = row.locator('.name-btn');
  await opener.click();
  const drawer = page.locator('dialog.ev-drawer:modal');
  await expect(
    drawer.getByRole('link', { name: /Raw record JSON/ }),
  ).toHaveAttribute('href', /test-fixtures/);
  await expect(page.locator('#open-record')).toHaveCount(0);
  for (let tab = 0; tab < 10; tab++) {
    await page.keyboard.press('Tab');
    expect(
      await drawer.evaluate(
        (el) =>
          document.activeElement === document.body ||
          el.contains(document.activeElement),
      ),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('reduced motion shows the final branch history and moves rows and lines at once', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#agent-workflows');
  const diagram = page.locator('section.pair figure.diagram');
  await expect(diagram).toBeVisible();
  const frame = () =>
    diagram.evaluate((figure) => ({
      drawing: figure.classList.contains('play'),
      animations: figure.getAnimations({ subtree: true }).length,
      marks: [
        ...new Set(
          [...figure.querySelectorAll('.seg, .dot, .end, .note, .symbol')].map(
            (mark) => {
              const style = getComputedStyle(mark);
              return `${style.opacity} ${style.strokeDashoffset}`;
            },
          ),
        ),
      ],
    }));
  const still = { drawing: false, animations: 0, marks: ['1 0px'] };
  expect(await frame()).toEqual(still);
  await diagram.getByRole('button', { name: 'Replay' }).click();
  expect(await frame()).toEqual(still);

  await page.locator('#sort-ops_agent').click();
  await expect(page.locator('#macro-table th.plate')).toContainText(
    'Operations agent',
  );
  expect(
    await page
      .locator('#macro-table tbody tr')
      .evaluateAll((rows) => rows.flatMap((row) => row.getAnimations()).length),
  ).toBe(0);

  const heights = () =>
    page
      .locator('.ranks g.sys circle.dot')
      .evaluateAll((dots) => dots.map((dot) => getComputedStyle(dot).cy));
  const ranked = await heights();
  await page.locator('.ranks .mode[data-mode="gap"]').click();
  await expect.poll(heights).not.toEqual(ranked);
  const gaps = await heights();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(await heights()).toEqual(gaps);
});

test('new upstream workflows keep their names and have no invented diagrams', async ({
  page,
}) => {
  const extra: Readonly<Record<string, string>> = {
    s7_new: 'S7 New scenario',
    s8_new: 'S8 Another',
    s9_new: 'S9 Third',
  };
  await useFixture(page, (fixture) => {
    const source = fixture.macroCampaigns[0]!;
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
  await expect(page.locator('#workflow-scene figure.diagram')).toHaveCount(0);
  await expect(page.locator('#workflow-caption')).toBeHidden();
  await expect(page.locator('#workflow-ops-block')).toBeHidden();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(page.locator('#macro-table thead th.wf')).toHaveCount(9);
  const copied = await page
    .locator('#macro-table button.cell[id$="-rl_env"]')
    .innerText();
  for (const [key, name] of Object.entries(extra)) {
    await expect(page.locator(`#sort-${key}`)).toHaveText(`${name} (s)`);
    await expect(
      page.locator(`#macro-table button.cell[id$="-${key}"]`),
    ).toHaveText(copied);
  }
  await page.locator('#sort-s8_new').click();
  const panel = page.locator('.pair');
  await expect(page.locator('#p-title')).toHaveText('S8 Another');
  await expect(panel.locator('.stepper .pos')).toHaveText('8 of 9');
  await expect(panel.locator('figure.diagram')).toHaveCount(0);
  await expect(panel.locator('.ops-line')).toHaveCount(0);
  await expect(
    panel.getByRole('button', { name: 'Scenario ranking' }),
  ).toBeVisible();
});

test('search narrows the timetable, its evidence, the rank chart, the ranking view and the count to the same records', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const source = fixture.macroCampaigns[0]!;
    return {
      ...fixture,
      macroCampaigns: [
        {
          ...source,
          system: 'Machine Only',
          folder: 'machine-only',
          campaign_id: 'matching-machine',
          machine: 'machine-only-marker',
        },
        // Faster on the sorted workflow, so hiding it shows whether ranks and the panel follow the search.
        {
          ...source,
          system: 'Other System',
          folder: 'other-system',
          campaign_id: 'other-machine',
          machine: 'other-machine-marker',
          attempts: {
            ...source.attempts,
            rl_env: {
              ...source.attempts.rl_env!,
              outcome: { status: 'verified', reasons: [], completion_sec: 1 },
            },
          },
        },
      ],
    };
  });
  await page.goto('/#agent-workflows');
  const rows = page.locator('#macro-table tbody tr'),
    panel = page.locator('.pair'),
    search = page.getByRole('searchbox', {
      name: 'Search systems and configurations',
    });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Other System');
  await search.fill('machine-only-marker');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Machine Only');
  await expect(page).toHaveURL(/q=machine-only-marker/);
  // Search hides rows without changing the comparison, so Machine Only keeps its rank.
  await expect(rows.locator('td.rank')).toHaveText('2');
  await expect(page.locator('.ranks g.sys.out .lbl.left')).toHaveText(
    'Other System',
  );
  await expect(page.locator('.ranks g.sys:not(.out) .lbl.left')).toHaveText(
    'Machine Only',
  );
  await expect(panel.locator('.best')).toContainText('Machine Only');
  await rows.locator('button.cell').first().click();
  await expect(page.locator('.ev-drawer .stepper .pos')).toHaveText('1 of 1');
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Scenario ranking' }).click();
  await expect(page).toHaveURL(/#ranking\?(.+&)?q=machine-only-marker/);
  const ranked = page.locator('#ranking-view .rank-t tbody tr');
  await expect(ranked).toHaveCount(1);
  await expect(ranked).toContainText('Machine Only');
  await expect(page.locator('#ranking-view')).toContainText(
    'The leaderboard filters hide some systems.',
  );
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Agent scenarios' })
    .click();
  await expect(search).toHaveValue('machine-only-marker');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('#macro-shown')).toContainText('1 of 2 systems');
});

test('picking a workflow head sorts by it and picking it again reverses the order without renumbering ranks', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  const head = page.locator('#sort-ops_agent'),
    plate = page.locator('#macro-table th.plate');
  const order = () =>
    page
      .locator('#macro-table tbody tr')
      .evaluateAll((rows) =>
        rows.map((row) => [
          row.querySelector('td.rank')?.textContent ?? '',
          row.querySelector('.nm')?.textContent ?? '',
        ]),
      );
  await expect(head).toHaveAccessibleName('Sort by Operations agent (s)');
  await head.click();
  await expect(plate).toContainText('Operations agent');
  await expect(head.locator('.head-order')).toHaveAttribute(
    'data-order',
    'asc',
  );
  await expect(head.locator('.head-order svg.head-order-icon')).toBeVisible();
  await expect(plate).toHaveAttribute('aria-sort', 'ascending');
  await expect(head).toHaveAccessibleName(
    'Operations agent (s) fastest first. Reverse the order',
  );
  await expect(head).toBeFocused();
  await expect(page.locator('#p-title')).toHaveText('Operations agent');
  await expect(page).toHaveURL(/workflow=ops_agent/);
  const ascending = await order();
  // The system without a verified Operations agent attempt stays last and unranked.
  expect(ascending.map(([rank]) => rank)).toEqual([
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '—',
  ]);
  await head.click();
  await expect(plate).toHaveAttribute('aria-sort', 'descending');
  await expect(head.locator('.head-order')).toHaveAttribute(
    'data-order',
    'desc',
  );
  await expect(head.locator('.head-order svg.head-order-icon')).toBeVisible();
  await expect(head).toHaveAccessibleName(
    'Operations agent (s) slowest first. Reverse the order',
  );
  await expect(page).toHaveURL(/order=desc/);
  const descending = await order();
  expect(descending).toEqual([
    ...ascending.slice(0, 7).reverse(),
    ...ascending.slice(7),
  ]);
  await page.reload();
  await expect(plate).toHaveAttribute('aria-sort', 'descending');
  await expect.poll(order).toEqual(descending);
});

test('the ranking view draws zero-based bars, keeps unranked systems apart and keeps the board filters', async ({
  page,
}) => {
  await page.goto('/#agent-workflows?workflow=ops_agent');
  await page.locator('#matrix-filter-toggle').click();
  const systems = page.locator('#macro-chip-system');
  await systems.locator('summary').click();
  await systems.getByRole('checkbox', { name: 'Chronos' }).uncheck();
  await expect(page.locator('#macro-table tbody tr')).toHaveCount(7);
  await page
    .locator('.pair')
    .getByRole('button', { name: 'Scenario ranking' })
    .click();
  await expect(page).toHaveURL(/#ranking\?workflow=ops_agent&systems=/);
  await expect(page.locator('#leaderboard-title')).toHaveText(
    'Operations agent',
  );
  await expect(
    page.getByRole('tab', { name: 'Operations agent', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  const view = page.locator('#ranking-view'),
    table = view.locator('.rank-t tbody');
  const about = view.locator('.pair');
  await expect(about.locator('#p-title')).toHaveText('About this workflow');
  const story = (await about.locator('.story').boundingBox())!,
    diagram = (await about.locator('figure.diagram').boundingBox())!;
  expect(story.y).toBeLessThan(diagram.y);
  await expect(view).toContainText(
    'The leaderboard filters hide some systems.',
  );
  await expect(table).not.toContainText('Chronos');
  const ranked = table.locator('tr:has(.bar-fill)');
  await expect(ranked).toHaveCount(6);
  // Bars start at zero: each bar fills its track by its time over the slowest time.
  const bars = await ranked.evaluateAll((trs) =>
    trs.map((tr) => [
      tr.querySelector('.bar-fill')!.getBoundingClientRect().width /
        tr.querySelector('.bar-track')!.getBoundingClientRect().width,
      Number(tr.querySelector('td.num')!.textContent),
    ]),
  );
  const slowest = Math.max(...bars.map(([, seconds]) => seconds));
  for (const [share, seconds] of bars)
    expect(share).toBeCloseTo(seconds / slowest, 2);
  await expect(table.locator('.rest-head')).toHaveText(
    'Not ranked: unsuccessful or not run',
  );
  const unranked = table.locator('.rest-head ~ tr');
  await expect(unranked).toHaveCount(1);
  await expect(unranked).toContainText('PostgreSQL (FILE_COPY)');
  await expect(unranked.locator('.status-chip')).toBeVisible();
  await expect(unranked.locator('.bar-fill')).toHaveCount(0);
  await expect(view.locator('.ops-t')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Data agent', exact: true }).click();
  await expect(page).toHaveURL(/#ranking\?workflow=data_agent&systems=/);
  await expect(table).not.toContainText('Chronos');
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Agent scenarios' })
    .click();
  await expect(page.locator('#macro-table th.plate')).toContainText(
    'Data agent',
  );
  await expect(page.locator('#macro-table tbody tr')).toHaveCount(7);
});

test('moving between the board and the ranking view focuses the page heading', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  const heading = page.locator('#leaderboard-title');
  await page
    .locator('.pair')
    .getByRole('button', { name: 'Scenario ranking' })
    .click();
  await expect(page.locator('#ranking-view')).toBeVisible();
  await expect(heading).toHaveText('Agentic RL environment');
  await expect(heading).toBeFocused();
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Agent scenarios' })
    .click();
  await expect(page.locator('#macro-table')).toBeVisible();
  await expect(heading).toBeFocused();
});

test('uses the production timetable and color scale for the local BB2 archive', async ({
  page,
}) => {
  await useFixture(page, (fixture) => ({
    ...fixture,
    macroArchive: macroArchiveFixture,
  }));
  await page.goto('/#agent-workflows');
  const table = page.locator('#macro-table');
  await expect(table).toBeVisible();
  await expect(page.locator('#macro-view table')).toHaveCount(1);
  await expect(
    page.getByText('BB2 archive preview · Hardware not recorded', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator('#macro-view .table-caption')).toContainText(
    'one archived run per system and scenario',
  );
  await expect(table.getByRole('rowheader')).toHaveCount(3);
  await expect(
    table.locator('thead th.wf button').filter({ hasText: '(s)' }),
  ).toHaveCount(6);
  await expect(page.locator('.workflow-summary .diagram')).toBeVisible();
  const chart = page.locator('.ranks');
  await expect(
    chart.getByRole('heading', { name: 'System rank by workflow' }),
  ).toBeVisible();
  await expect(chart.locator('g.sys circle.dot')).toHaveCount(3);
  await expect(chart.locator('g.sys .ico.bad')).toHaveCount(1);
  await chart
    .getByRole('button', { name: 'Gap to fastest', exact: true })
    .click();
  await expect(chart.locator('.rk')).toHaveClass(/mode-gap/);
  await expect(chart.locator('.lbl.left[tabindex="0"]')).toHaveCount(0);
  const name = chart.getByRole('button', { name: 'Follow Neon', exact: true });
  expect((await name.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await name.press('Enter');
  await expect(name).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('heading', { name: 'Imported engine runs' }),
  ).toHaveCount(0);
  const dolt = table.getByRole('button', {
    name: /Dolt, Operations agent: 550\.25 seconds/,
  });
  const doltgres = table.getByRole('button', {
    name: /Doltgres, Operations agent: 310\.25 seconds/,
  });
  const failed = table.getByRole('button', {
    name: /Neon, Operations agent: Failed/,
  });
  await expect(dolt.locator('..')).toHaveClass(/\bh1\b/);
  await expect(doltgres.locator('..')).toHaveClass(/\bh5\b/);
  await expect(failed.locator('..')).toHaveClass('tile na');
  await table.locator('#sort-ops_agent').click();
  await expect(
    table.getByRole('row', { name: /Neon/ }).locator('td.rank'),
  ).toHaveText('—');
  await expect(
    table.getByRole('row', { name: /Neon/ }).locator('td.rank'),
  ).toHaveAccessibleName('Not ranked: Failed');
  await expect(
    table.getByRole('row', { name: /Neon/ }).locator('td.na'),
  ).toHaveCount(6);
  await dolt.click();
  const sidebar = page.locator('.ev-drawer');
  await expect(sidebar.getByRole('heading', { name: 'Dolt' })).toBeFocused();
  await expect(sidebar).toContainText('Recorded wall-clock elapsed time');
  await expect(sidebar).toContainText('Invariant checks10 of 10 passed');
  await expect(sidebar).toContainText('Execution modeSimulation enabled');
  await expect(sidebar).not.toContainText('Setup time');
  await expect(page.locator('#figure-5')).toBeVisible();
  await expect(page.locator('#figure-5 .fig5-panel-unrecorded')).toHaveCount(4);
  await expect(page.locator('#figure-5 .fig5-unrecorded')).toHaveCount(0);
  await expect(
    sidebar.getByRole('link', { name: /Original engine summary JSON/ }),
  ).toHaveAttribute(
    'href',
    'archive/macro/macro_20261110/dolt_mysql/macro_ops_agent_dolt_mysql_e2e_stats.json',
  );
  await page.keyboard.press('Escape');
  await expect(sidebar).toHaveCount(0);
  await expect(dolt).toBeFocused();
  await failed.click();
  await expect(sidebar).toContainText(
    'Wall-clock elapsed (unranked, failed checks)',
  );
  await expect(sidebar).toContainText('Invariant checks8 of 10 passed');
  await expect(sidebar).toContainText('Failed checksS5.1, S5.2');
  await page.keyboard.press('Escape');

  const firstFig5Bar = page.locator('#figure-5 .fig5-bar-row').first();
  await firstFig5Bar.focus();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  // Opening Workflows from an archive preserves the archive source and results.
  await page.locator('#nav-workflows').click();
  await expect(page).toHaveURL(
    /#workflows\?.*source=macro_20261110%2Fsimulated/,
  );
  await expect(
    page.locator('#hardware-controls [role="combobox"]'),
  ).toContainText('BB2 archive');
  await page.locator('#workflow-ops_agent').click();
  await expect(page.locator('#workflow-results')).toContainText('550.25s');
  await expect(page.locator('#workflow-results')).toContainText('310.25s');
  await expect(page.locator('#workflow-results')).toContainText(
    'BB2 archive macro_20261110',
  );
  await page.locator('#nav-board').click();

  const source = page.locator('#hardware-controls [role="combobox"]');
  await source.click();
  await page.getByRole('option', { name: /AMD EPYC, 8 logical CPUs/ }).click();
  await expect(table.locator('tbody tr')).toHaveCount(8);
  await expect(page).toHaveURL(/source=leaderboard/);
  await page.reload();
  await expect(table.locator('tbody tr')).toHaveCount(8);
  await source.click();
  await page.getByRole('option', { name: /BB2 archive/ }).click();
  await expect(table.getByRole('rowheader')).toHaveCount(3);
  expect(
    (await new AxeBuilder({ page }).include('#macro-view').analyze())
      .violations,
  ).toEqual([]);
});

test('opening evidence keeps the breakdown chart below the timetable, filtered breakdown stays accessible, and methodology nests data ops in one column', async ({
  page,
}) => {
  // The methodology page nests the data-operation panel only when a data-operation record exists.
  await installDataOpsFixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#agent-workflows');
  await page.locator('#macro-table button.cell').first().click();
  await expect(page.locator('.ev-drawer')).toBeVisible();
  const tableBox = (await page.locator('#macro-table').boundingBox())!,
    fig5Box = (await page.locator('#macro-view .fig5').boundingBox())!;
  expect(tableBox.y).toBeLessThan(fig5Box.y);
  await page.keyboard.press('Escape');

  await page.locator('#matrix-search').fill('Dolt');
  await expect(
    page.locator('#macro-view .fig5 .fig5-sys-item.out').first(),
  ).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).include('#macro-view').analyze())
      .violations,
  ).toEqual([]);

  await page.goto('/#methodology');
  const microPanel = page.locator('#methodology-view > #micro-methodology');
  const dataopsPanel = microPanel.locator('> #dataops-methodology');
  await expect(dataopsPanel).toBeVisible();
  const microBox = (await microPanel.boundingBox())!,
    dataopsBox = (await dataopsPanel.boundingBox())!;
  expect(dataopsBox.x).toBeGreaterThanOrEqual(microBox.x);
  expect(dataopsBox.width).toBeGreaterThan(600);
});

test('work-counter-flagged S5 attempt still ranks by scenario correctness while surfacing runner audit', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const source = fixture.macroCampaigns[0]!;
    const peer = fixture.macroCampaigns[1]!;
    const opsAttempt = source.attempts.ops_agent!;
    return {
      ...fixture,
      macroCampaigns: [
        {
          ...source,
          preset: 'mini',
          attempts: {
            ...source.attempts,
            ops_agent: {
              ...opsAttempt,
              outcome: {
                status: 'failed',
                reasons: ['19 work units finished but only 16 were expected'],
                elapsed_sec: 42.5,
                setup_sec: 1.5,
                completion_sec: null,
              },
              effective: {
                schema: { scale_factor: 1 },
                workload: {
                  ops_agent: { incidents: 1, investigation_branches: 4 },
                },
              },
            },
          },
        },
        {
          ...peer,
          preset: 'mini',
        },
      ],
    };
  });
  await page.goto('/#agent-workflows');
  await expect(page.locator('#macro-meta')).toContainText('Reduced workload');
  const s5Cell = page
    .locator('#macro-table button.cell[id$="-ops_agent"]')
    .first();
  await expect(s5Cell).toHaveText('42.50');
  await expect(s5Cell.locator('..')).toHaveClass(/\bh[1-5]\b/);
  await s5Cell.click();
  const panel = page.locator('.ev-drawer');
  await expect(panel).toContainText('✓ Correct');
  await expect(panel).toContainText(
    'Runner auditFlagged: 19 work units finished but only 16 were expected',
  );
  const factsBox = (await panel.locator('dl.facts').boundingBox())!;
  const auditBox = (await panel
    .locator('dl.facts > div.fact-wide')
    .filter({ hasText: 'Runner audit' })
    .boundingBox())!;
  expect(Math.abs(auditBox.width - factsBox.width)).toBeLessThan(2);
  await panel.getByText('Attempt details', { exact: true }).click();
  await expect(panel).toContainText('OK call time (8 branch operations)');
  await page.keyboard.press('Escape');

  await page.locator('#nav-workflows').click();
  await page.locator('#workflow-ops_agent').click();
  await expect(page.locator('#workflow-results')).toContainText(
    'Reduced workload',
  );
  await expect(page.locator('#workflow-results')).toContainText(
    'W = 1, incidents = 1, investigation_branches = 4',
  );
});

test('a newly published system is shown on load and the Comparison selector reaches the earlier comparison without CI phase prefixes', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const [first, second] = fixture.macroCampaigns;
    if (!first || !second) throw new Error('the fixture needs two campaigns');
    // Two campaigns from before run phases, and one current Alpha run of a new system on the same host.
    const earlier = [first, second].map((campaign) => ({
      ...campaign,
      group: 'aaaaaaaaaaaa',
    }));
    const current = {
      ...first,
      system: 'NewDB',
      folder: 'newdb',
      campaign_id: 'feedf00d',
      source: 'test-fixtures/newdb-8-campaign.json',
      group: `macro-1.4/alpha/${first.preset}/simulation/${first.machine}`,
      phase: 'alpha' as const,
      started: '2026-12-01T10:00:00+00:00',
    };
    return { ...fixture, macroCampaigns: [current, ...earlier] };
  });
  await page.goto('/#agent-workflows');
  const rows = page.locator('#macro-table tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('NewDB');
  const runs = page.getByRole('combobox', { name: 'Comparison', exact: true });
  await expect(runs).not.toContainText('Alpha');
  await expect(runs).not.toContainText('Prod');
  await expect(runs).toContainText('NewDB');
  await expect(
    page
      .locator('.execution-mode')
      .getByRole('button', { name: 'About execution modes' }),
  ).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).include('#macro-view').analyze())
      .violations,
  ).toEqual([]);

  await page.setViewportSize({ width: 320, height: 800 });
  const field = page.locator('.table-tools > .select-field.host');
  const fieldBox = (await field.boundingBox())!;
  const controlBox = (await field.locator('.ts-control').boundingBox())!;
  expect(fieldBox.height).toBeCloseTo(controlBox.height + 2, 0);
  expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(320);

  await runs.click();
  await page.getByRole('option', { name: /Dolt/ }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.locator('#macro-table tbody')).not.toContainText('NewDB');
  await expect(runs).not.toContainText('Alpha');
  await expect(page).toHaveURL(/comparison=aaaaaaaaaaaa/);

  // A copied link opens the same earlier comparison. Choosing the current runs again drops it from the link.
  await page.reload();
  await expect(rows).toHaveCount(2);
  await runs.click();
  await page.getByRole('option', { name: /NewDB/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('NewDB');
  await expect(page).not.toHaveURL(/comparison=/);
});

test('different versions of the same system appear as separate rows with distinct labels, evidence, and filters', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const base = fixture.macroCampaigns.find((c) => c.folder === 'dolt')!;
    const peer = fixture.macroCampaigns.find((c) => c.folder !== 'dolt')!;
    const v14 = {
      ...base,
      system: 'Doltgres',
      version: '1.4.0',
      campaign_id: 'dg140001',
      source: 'test-fixtures/dolt-140-campaign.json',
      started: '2026-11-28T10:00:00+00:00',
      attempts: {
        ...base.attempts,
        rl_env: {
          ...base.attempts.rl_env!,
          outcome: {
            status: 'verified' as const,
            reasons: [],
            completion_sec: 44.5,
          },
        },
      },
    };
    const v15 = {
      ...base,
      system: 'Doltgres',
      version: '1.5.0',
      campaign_id: 'dg150001',
      source: 'test-fixtures/dolt-150-campaign.json',
      started: '2026-11-29T10:00:00+00:00',
      attempts: {
        ...base.attempts,
        rl_env: {
          ...base.attempts.rl_env!,
          outcome: {
            status: 'verified' as const,
            reasons: [],
            completion_sec: 21.25,
          },
        },
      },
    };
    return { ...fixture, macroCampaigns: [v15, v14, peer] };
  });
  await page.goto('/#agent-workflows');
  const rows = page.locator('#macro-table tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('#macro-table tbody')).toContainText('v1.4.0');
  await expect(page.locator('#macro-table tbody')).toContainText('v1.5.0');

  // Clicking each Doltgres version opens its own evidence drawer without colliding.
  await page.locator('#cell-dg150001-rl_env').click();
  const drawer = page.locator('dialog.ev-drawer');
  await expect(drawer.locator('#ev-title')).toHaveText('Doltgres v1.5.0');
  await expect(drawer.locator('.reading')).toContainText('21.25');
  await page.keyboard.press('Escape');

  await page.locator('#cell-dg140001-rl_env').click();
  await expect(drawer.locator('#ev-title')).toHaveText('Doltgres v1.4.0');
  await expect(drawer.locator('.reading')).toContainText('44.5');
  await page.keyboard.press('Escape');

  // Rank chart and performance breakdown distinguish both Doltgres versions.
  await expect(page.locator('.ranks')).toContainText('Doltgres v1.4.0');
  await expect(page.locator('.ranks')).toContainText('Doltgres v1.5.0');
  await expect(page.locator('#figure-5')).toContainText('Doltgres v1.4.0');
  await expect(page.locator('#figure-5')).toContainText('Doltgres v1.5.0');

  // System filter chip lets each version be toggled independently.
  await page.locator('#matrix-filter-toggle').click();
  const systemsChip = page.locator('#macro-chip-system');
  await systemsChip.locator('summary').click();
  await systemsChip
    .getByRole('checkbox', { name: 'Doltgres v1.4.0' })
    .uncheck();
  await expect(rows).toHaveCount(2);
  await expect(page.locator('#macro-table tbody')).toContainText('v1.5.0');
  await expect(page.locator('#macro-table tbody')).not.toContainText('v1.4.0');
});

test('execution mode switches the comparison, ranks and saved link together', async ({
  page,
}) => {
  await useFixture(page, (fixture) => {
    const sim = fixture.macroCampaigns[0]!;
    return {
      ...fixture,
      macroCampaigns: [
        sim,
        {
          ...sim,
          native_only: true,
          campaign_id: 'native-run',
          attempts: {
            ...sim.attempts,
            rl_env: {
              ...sim.attempts.rl_env!,
              outcome: { status: 'verified', completion_sec: 19, reasons: [] },
              evidence: { ...sim.attempts.rl_env!.evidence, elapsed_sec: 19 },
            },
          },
        },
      ],
    };
  });
  await page.goto('/#agent-workflows');
  const modes = page.getByRole('group', {
    name: 'Execution mode',
    exact: true,
  });
  const native = modes.getByRole('button', {
    name: 'Native only',
    exact: true,
  });
  const simulation = modes.getByRole('button', {
    name: 'Simulation enabled',
    exact: true,
  });
  await expect(simulation).toHaveAttribute('aria-pressed', 'true');
  await native.focus();
  await page.keyboard.press('Space');
  await expect(native).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/comparison=.*true/);
  await expect(page.locator('#cell-native-run-rl_env')).toHaveText(
    /^19(?:\.00)?$/,
  );
  await page.reload();
  await expect(native).toHaveAttribute('aria-pressed', 'true');
  await simulation.click();
  await expect(page.locator('#cell-native-run-rl_env')).toHaveCount(0);
  await expect(page).not.toHaveURL(/comparison=/);
});

test('a single recorded mode stays visible without offering an unmeasured comparison', async ({
  page,
}) => {
  await page.goto('/#agent-workflows');
  const modes = page.getByRole('group', {
    name: 'Execution mode',
    exact: true,
  });
  await expect(
    modes.getByRole('button', { name: 'Simulation enabled' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    modes.getByRole('button', { name: 'Native only (not run)' }),
  ).toBeDisabled();
});

test('switches between modes of the same archive without switching to verified campaigns', async ({
  page,
}) => {
  const sim = macroArchiveFixture.find((row) => row.scenario === 'rl_env')!;
  await useFixture(page, (fixture) => ({
    ...fixture,
    macroArchive: [
      sim,
      {
        ...sim,
        system: 'Native archive system',
        evidence: { ...sim.evidence, native_only: true },
      },
    ],
  }));
  await page.goto('/#agent-workflows');
  const modes = page.getByRole('group', {
    name: 'Execution mode',
    exact: true,
  });
  await modes.getByRole('button', { name: 'Native only', exact: true }).click();
  await expect(page).toHaveURL(/source=macro_20261110%2Fnative/);
  await expect(page.locator('#macro-table tbody')).toContainText(
    'Native archive system',
  );
  await page.reload();
  await expect(
    modes.getByRole('button', { name: 'Native only', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
});
