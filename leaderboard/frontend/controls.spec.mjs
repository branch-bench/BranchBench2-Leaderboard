import {test, expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.beforeEach(async ({page}) => {
    await page.goto('/#agent-workflows');
    await expect(page.locator('#macro-groups tbody tr')).toHaveCount(10);
});

test('library dropdown keeps one CPU configuration across both suites and shared URLs', async ({page}) => {
    const host = page.getByRole('combobox', {name: 'Host CPU configuration', exact: true});
    await expect(host).toHaveCount(1);
    await expect(page.locator('#hardware-controls').getByRole('combobox')).toHaveCount(1);
    await host.focus();
    await host.press('Backspace');
    await expect(host).toContainText('8 logical CPUs');
    await expect(page.locator('#macro-groups tbody tr')).toHaveCount(10);
    await host.press('Escape');
    await host.click();
    await page.getByRole('option', {name: /16 logical CPUs/}).click();
    await expect(host).toContainText('16 logical CPUs');
    await expect(page.locator('#macro-groups tbody tr')).toHaveCount(10);
    await page.getByRole('tab', {name: 'Microbench'}).click();
    await expect(page.locator('#groups tbody tr')).toHaveCount(10);
    await expect(host).toContainText('16 logical CPUs');
    await page.reload();
    await expect(host).toContainText('16 logical CPUs');
    await expect(page.locator('#groups tbody tr')).toHaveCount(10);
});

test('keyboard changes workflow and supports Escape without changing the selection', async ({page}) => {
    const workflow = page.getByRole('combobox', {name: 'Workflow', exact: true});
    await workflow.focus();
    await workflow.press('ArrowDown');
    await workflow.press('Enter');
    await expect(workflow).toHaveText('Operations agent');
    await workflow.focus();
    await workflow.press('ArrowDown');
    await workflow.press('ArrowDown');
    await workflow.press('Escape');
    await expect(workflow).toHaveAttribute('aria-expanded', 'false');
    await expect(workflow).toHaveText('Operations agent');
});

test('heatmap separates fast and slow durations without tinting failure outcomes', async ({page}) => {
    const rows = page.locator('#macro-groups tbody tr');
    await expect(rows.first().locator('td').first()).toHaveAttribute('data-heat', '5');
    await expect(rows.last().locator('td').first()).toHaveAttribute('data-heat', '1');
    const failures = page.locator('#macro-groups td:has(.wf-status)');
    await expect(failures).toHaveCount(5);
    for (const cell of await failures.all()) await expect(cell).not.toHaveAttribute('data-heat');
    const colors = await page.locator('#macro-groups .heat .cell-inspect').evaluateAll(cells =>
        [...new Set(cells.map(cell => getComputedStyle(cell).backgroundColor))]);
    expect(colors).toHaveLength(5);
});

test('insight dropdowns keep the selected workload when switching suites', async ({page}) => {
    await page.goto('/#insights');
    const metric = page.getByRole('combobox', {name: 'Chart workload', exact: true});
    await metric.click();
    await page.getByRole('option', {name: 'Operations agent', exact: true}).click();
    await expect(metric).toHaveText('Operations agent');
    await page.getByRole('tab', {name: 'Microbench'}).click();
    await expect(metric).toHaveText('Time to first query');
    await page.getByRole('tab', {name: 'Macrobench'}).click();
    await expect(metric).toHaveText('Operations agent');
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
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('comparison controls and heatmap pass automated accessibility checks', async ({page}) => {
    // React mounts the existing fade after load. Measure the settled interface.
    await page.locator('#macro-view').evaluate(element =>
        Promise.all(element.getAnimations({subtree: true}).map(animation => animation.finished)));
    const result = await new AxeBuilder({page}).include('#hardware-controls').include('#macro-groups').include('.analysis-controls')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(result.violations).toEqual([]);
});
