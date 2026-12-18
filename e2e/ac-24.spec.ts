// AC-24: attacks and Pause in the UI (SPEC §9.1, §5.4), against the stand.
import { test, expect } from '@playwright/test';
import { cancelLeftover, collectErrors, LIVE, NEEDS_STAND, painted, startJob, waitDone } from './live.ts';

test.afterEach(({ page }) => cancelLeftover(page));

const ATTACKS = [
  { mode: 'wrong_key', reason: 'GCM_AUTH_FAIL' },
  { mode: 'garbage', reason: 'SSIM_FAIL' },
  { mode: 'upscale', reason: 'TILE_FAIL' },
] as const;

for (const { mode, reason } of ATTACKS) {
  test(`Inject Rogue Worker: ${mode} → ${reason} banner, W2 cut off, job runs to the end`, async ({ page }) => {
    test.skip(!LIVE, NEEDS_STAND);
    test.setTimeout(12 * 60_000);
    const errors = collectErrors(page);
    await page.goto('/studio');
    // The attack is switched on once our job is running (as in the demo): the W2 mode applies to W2's next frame of
    // any job, so switching it on early would hit someone else's job while ours is still queued.
    await startJob(page);
    await page.getByTestId('tab-workers').click();
    await page.getByTestId(`rogue-${mode}`).check();
    await page.getByTestId('rogue-inject').click();

    const banner = page.getByTestId('cb-banner');
    await expect(banner).toHaveAttribute('data-reason', reason, { timeout: 4 * 60_000 });
    await expect(page.getByTestId('cb-worker')).toContainText('W2');
    await expect(page.getByTestId('cb-loss')).toHaveText(/^\d+\.\d+$/);
    // W2 cut off: the worker row in the Workers tab
    await expect(page.getByTestId('worker-w2')).toHaveAttribute('data-state', 'cut');

    await waitDone(page);

    if (mode === 'upscale') {
      // two non-empty enlarged tiles side by side: the reference one and the crop from the decrypted frame
      await page.locator('[data-testid^="frame-"]', { has: page.getByTestId('attempt-fail') }).first().click();
      await page.getByTestId('inspector-attempt-0').click();
      const checks = page.getByTestId('inspector-checks'); // checks are collapsed into a summary line
      if ((await checks.getAttribute('open')) === null) await checks.locator('> summary').click();
      await expect(page.getByTestId('inspector-tiles')).toBeVisible();
      expect(await painted(page, 'tile-ref')).toBe(true);
      expect(await painted(page, 'tile-crop')).toBe(true);
    }
    expect(errors, 'errors in Console').toEqual([]);
  });
}

test('Pause: Artist remaining balance shown, 10 s without new payments', async ({ page }) => {
  test.skip(!LIVE, NEEDS_STAND);
  test.setTimeout(12 * 60_000);
  await page.goto('/studio');
  await startJob(page);
  await page.getByTestId('tab-log').click();
  const rows = page.getByTestId('payment-row');
  await expect(rows.nth(2)).toBeVisible({ timeout: 2 * 60_000 });
  await page.getByTestId('job-pause').click();
  await expect(page.getByTestId('job-status')).toHaveText('paused');
  await expect(page.getByTestId('artist-remaining')).toHaveText(/\d+\.\d+/);
  await page.waitForTimeout(2_000); // in-flight payments finish
  const paid = await rows.count();
  await page.waitForTimeout(10_000);
  expect(await rows.count()).toBe(paid);
  await page.getByTestId('job-resume').click();
  await waitDone(page);
});
