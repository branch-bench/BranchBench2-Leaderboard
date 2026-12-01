import {test, expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {installBenchmarkFixtures} from './browser-fixtures.ts';

// Waits until every animation under the element has finished or been cancelled, so checks measure the settled interface.
const settle = locator => locator.evaluate(async element => {
    await Promise.allSettled(element.getAnimations({subtree: true}).map(animation => animation.finished));
});

test.beforeEach(async ({page}) => {
    await installBenchmarkFixtures(page);
    await page.goto('/#agent-workflows');
    await expect(page.locator('#macro-table tbody tr')).toHaveCount(8);
});

test('library dropdown keeps one CPU configuration across both suites and shared URLs', async ({page}) => {
    const host = page.getByRole('combobox', {name: 'Host CPU configuration', exact: true});
    const rows = page.locator('#macro-table tbody tr');
    await expect(host).toHaveCount(1);
    await expect(page.locator('#hardware-controls').getByRole('combobox')).toHaveCount(1);
    const eight = await rows.first().getAttribute('data-id');
    await host.focus();
    await host.press('Backspace');
    await expect(host).toContainText('8 logical CPUs');
    await expect(rows).toHaveCount(8);
    await host.press('Escape');
    await host.click();
    await page.getByRole('option', {name: /16 logical CPUs/}).click();
    await expect(host).toContainText('16 logical CPUs');
    await expect(rows).toHaveCount(8);
    await expect(rows.first()).not.toHaveAttribute('data-id', eight);
    const sixteen = await rows.first().getAttribute('data-id');
    await page.getByRole('tab', {name: 'Microbench'}).click();
    await expect(page.getByRole('tablist', {name: 'Branch operations'}).getByRole('tab')).toHaveCount(9);
    await expect(host).toContainText('16 logical CPUs');
    await page.reload();
    await expect(host).toContainText('16 logical CPUs');
    await expect(page.getByRole('tablist', {name: 'Branch operations'}).getByRole('tab')).toHaveCount(9);
    await page.getByRole('tab', {name: 'Macrobench'}).click();
    await expect(host).toContainText('16 logical CPUs');
    await expect(rows.first()).toHaveAttribute('data-id', sixteen);
});

test('keyboard switches suites and workflows, and Escape keeps the host selection', async ({page}) => {
    const macro = page.getByRole('tab', {name: 'Macrobench'});
    const micro = page.getByRole('tab', {name: 'Microbench'});
    await macro.focus();
    await macro.press('ArrowRight');
    await expect(micro).toBeFocused();
    await expect(micro).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tablist', {name: 'Branch operations'}).getByRole('tab')).toHaveCount(10);
    await micro.press('Home');
    await expect(macro).toBeFocused();
    await expect(macro).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#macro-table tbody tr')).toHaveCount(8);
    await expect(page).toHaveURL(/#agent-workflows$/);

    // Focus opens the host menu on the selected option, and each arrow moves the highlight.
    const host = page.getByRole('combobox', {name: 'Host CPU configuration', exact: true});
    await host.focus();
    await host.press('ArrowDown');
    await expect(host).toHaveAttribute('aria-expanded', 'true');
    const sixteen = await page.getByRole('option', {name: /16 logical CPUs/}).getAttribute('id');
    await expect(host).toHaveAttribute('aria-activedescendant', sixteen);
    await host.press('Escape');
    await expect(host).toHaveAttribute('aria-expanded', 'false');
    await expect(host).toContainText('8 logical CPUs');
    await page.reload();
    await expect(macro).toHaveAttribute('aria-selected', 'true');
    await host.focus();
    await host.press('ArrowDown');
    await host.press('Enter');
    await expect(host).toContainText('16 logical CPUs');
    await expect(page).toHaveURL(/host=/);

    await page.locator('.pair').getByRole('button', {name: 'End-to-end performance'}).click();
    const workflows = page.getByRole('tablist', {name: 'Workflow'});
    const first = workflows.getByRole('tab', {name: 'Agentic RL environment', exact: true});
    const second = workflows.getByRole('tab', {name: 'Agent context management', exact: true});
    const last = workflows.getByRole('tab', {name: 'Data agent', exact: true});
    await first.focus();
    await first.press('ArrowRight');
    await expect(second).toBeFocused();
    await expect(second).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#leaderboard-title')).toHaveText('Agent context management');
    await expect(page).toHaveURL(/#ranking\?workflow=context_mgmt/);
    await second.press('ArrowLeft');
    await expect(first).toBeFocused();
    await first.press('ArrowLeft');
    await expect(last).toBeFocused();
    await expect(last).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#leaderboard-title')).toHaveText('Data agent');
});

test('heatmap shades each workflow column from fastest to slowest and keeps failure outcomes neutral', async ({page}) => {
    const rows = page.locator('#macro-table tbody tr');
    await expect(rows.first().locator('td.tile').first()).toHaveClass(/\bh5\b/);
    await expect(rows.last().locator('td.tile').first()).toHaveClass(/\bh1\b/);
    // Every column ranks on its own, so each one runs from the darkest class to the lightest.
    const extremes = await rows.evaluateAll(trs => Array.from(trs[0].querySelectorAll('td.tile'), (_, column) => {
        const levels = trs.flatMap(tr => {
            const match = /\bh([1-5])\b/.exec(tr.querySelectorAll('td.tile')[column].className);
            return match ? [Number(match[1])] : [];
        });
        return [Math.min(...levels), Math.max(...levels)];
    }));
    expect(extremes).toEqual(Array(6).fill([1, 5]));
    const failures = page.locator('#macro-table td.na');
    await expect(failures).toHaveCount(5);
    for (const cell of await failures.all()) {
        await expect(cell).not.toHaveClass(/\bh[1-5]\b/);
        await expect(cell.locator('.outcome-mark')).toHaveText('✗');
    }
    expect([...new Set(await failures.locator('.status-word').allTextContents())].sort())
        .toEqual(['Failed', 'Timed out', 'Unsupported']);
    const backgrounds = selector => page.locator(selector).evaluateAll(cells =>
        [...new Set(cells.map(cell => getComputedStyle(cell).backgroundColor))]);
    const heat = await backgrounds('#macro-table td.tile:not(.na)');
    const neutral = await backgrounds('#macro-table td.na');
    expect(heat).toHaveLength(5);
    expect(neutral).toHaveLength(1);
    expect(heat).not.toContain(neutral[0]);
    expect(neutral[0]).not.toBe('rgba(0, 0, 0, 0)');
});

test('compact controls and dropdown menus fit a phone viewport', async ({page}) => {
    const host = page.getByRole('combobox', {name: 'Host CPU configuration', exact: true});
    expect((await host.boundingBox()).width).toBeLessThanOrEqual(420);
    await page.setViewportSize({width: 390, height: 844});
    await host.click();
    const menu = page.getByRole('listbox', {name: 'Host CPU configuration', exact: true});
    await expect(menu).toBeVisible();
    const bounds = await menu.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await page.getByRole('option', {name: /16 logical CPUs/}).click();
    await expect(host).toContainText('16 logical CPUs');
    await page.locator('details.menu summary').click();
    const navigation = page.getByRole('navigation', {name: 'Main navigation, compact'});
    await expect(navigation).toBeVisible();
    const links = await navigation.boundingBox();
    expect(links.x).toBeGreaterThanOrEqual(0);
    expect(links.x + links.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('comparison controls, the timetable and its evidence pass automated accessibility checks', async ({page}) => {
    const scan = () => new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']);
    const board = page.locator('#macro-view');
    // React fades the panel in and the branch diagram draws itself after load. Measure the settled interface.
    await settle(board);
    expect((await scan().include('#hardware-controls').include('#macro-view').analyze()).violations).toEqual([]);
    await page.locator('#matrix-filter-toggle').click();
    await expect(page.locator('#macro-filters')).toBeVisible();
    expect((await scan().include('#macro-filters').analyze()).violations).toEqual([]);
    await page.locator('#macro-table td.h5 button.cell').first().click();
    await expect(page.getByText('Attempt details', {exact: true})).toBeVisible();
    await settle(board);
    expect((await scan().include('#macro-view').analyze()).violations).toEqual([]);
    await page.keyboard.press('Escape');
    await page.locator('#macro-table td.na button.cell').first().click();
    await expect(page.locator('.ev-drawer .reading .status-chip')).toBeVisible();
    await settle(board);
    expect((await scan().include('#macro-view').analyze()).violations).toEqual([]);
    await page.getByText('Attempt details', {exact: true}).click();
    const details = page.locator('.ev-drawer details[open]').first();
    await expect(details).toBeVisible();
    expect((await scan().include('.ev-drawer .record-details').analyze()).violations).toEqual([]);
});
