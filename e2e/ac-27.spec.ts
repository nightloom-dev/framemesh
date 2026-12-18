// AC-27: the /guide page (SPEC §9.2, §11), on the built Studio, without backend.
import { test, expect } from '@playwright/test';

test('/guide: 5 steps with checkboxes, Real vs Simulated, metrics, Why only Fiber', async ({ page }) => {
  await page.goto('/guide');
  for (let i = 1; i <= 5; i++) await expect(page.getByTestId(`guide-step-${i}`).getByRole('checkbox')).toBeVisible();
  // a checkmark survives a reload
  await page.getByTestId('guide-step-2').getByRole('checkbox').check();
  await page.reload();
  await expect(page.getByTestId('guide-step-2').getByRole('checkbox')).toBeChecked();
  await expect(page.getByTestId('guide-step-1').getByRole('checkbox')).not.toBeChecked();

  // every row of the SPEC §11 table (11 components)
  await expect(page.getByTestId('real-vs-simulated').locator('tbody tr')).toHaveCount(11);

  // default recording metrics: four stages with numbers or a dash, not an empty table
  const rows = page.getByTestId('metrics-table').locator('tbody tr');
  await expect(page.getByTestId('metrics-run')).toContainText(/\S/);
  for (const stage of ['Render', 'Encrypt', 'Payment', 'Verify']) {
    await expect(rows.filter({ hasText: stage }).first().locator('td.num').first()).toHaveText(/^(\d+|—)$/);
  }
  await expect(rows.filter({ hasText: 'Success rate' })).toContainText(/\d+(\.\d+)?%/);

  // Why only Fiber: 4 rails, USD amounts only here
  await expect(page.getByTestId('why-fiber').locator('tbody tr')).toHaveCount(4);
});

test('/addon: steps, stand address, panel preview, file link', async ({ page, request }) => {
  await page.goto('/addon');
  await expect(page.getByTestId('addon-steps')).toContainText('Install from Disk');
  await expect(page.getByTestId('addon-origin')).toHaveText(new URL(page.url()).origin);
  await expect(page.getByTestId('addon-panel-preview')).toContainText('Price per frame (CKB)');
  const href = await page.getByTestId('addon-link').getAttribute('href');
  const res = await request.get(href!);
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain('bl_info');
});
