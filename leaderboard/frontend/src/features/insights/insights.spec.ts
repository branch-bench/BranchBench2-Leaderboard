import { expect, test } from '@playwright/test';

test('insight carousel supports keyboard and direct scrolling with inactive slides inert', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#insights');
  const track = page.locator('#insights-track');
  await expect(page.locator('#insights-position')).toHaveText('1 of 3');
  await track.focus();
  await track.press('End');
  await expect(page.locator('#insights-position')).toHaveText('3 of 3');
  expect(
    await page
      .locator('.insights-slide')
      .evaluateAll((slides) =>
        slides.map((slide) => (slide as HTMLElement).inert),
      ),
  ).toEqual([true, true, false]);
  await track.press('Home');
  await expect(page.locator('#insights-position')).toHaveText('1 of 3');
  await track.evaluate((element) => {
    element.scrollTo({ left: element.clientWidth, behavior: 'instant' });
  });
  await expect(page.locator('#insights-position')).toHaveText('2 of 3');
  await page.getByRole('button', { name: 'Next chart', exact: true }).click();
  await expect(page.locator('#insights-position')).toHaveText('3 of 3');
});

test('insight chart selections stay separate between suites and open result evidence', async ({
  page,
}) => {
  await page.goto('/#insights');
  const metric = page.getByRole('combobox', {
    name: 'Chart workload',
    exact: true,
  });
  await metric.click();
  await page
    .getByRole('option', { name: 'Operations agent', exact: true })
    .click();
  await page.getByRole('tab', { name: 'Microbench' }).click();
  await expect(metric).toHaveText('Time to first query');
  await metric.click();
  await page.getByRole('option', { name: 'Point read', exact: true }).click();
  await page.getByRole('tab', { name: 'Macrobench' }).click();
  await expect(metric).toHaveText('Operations agent');
  const bar = page.locator('#insights-plot-0 .insight-row').first();
  await bar.click();
  await expect(page.locator('#run-dialog')).toBeVisible();
  await expect(page.locator('#run-body')).toContainText('Operations agent');
  await page.locator('#close-run').click();
  await expect(bar).toBeFocused();
  await page.getByRole('tab', { name: 'Microbench' }).click();
  await expect(metric).toHaveText('Point read');
});
