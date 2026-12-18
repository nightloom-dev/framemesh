// AC-24: атаки и Pause в UI (SPEC §9.1, §5.4) — против стенда.
import { test, expect } from '@playwright/test';
import { cancelLeftover, collectErrors, LIVE, NEEDS_STAND, painted, startJob, waitDone } from './live.ts';

test.afterEach(({ page }) => cancelLeftover(page));

const ATTACKS = [
  { mode: 'wrong_key', reason: 'GCM_AUTH_FAIL' },
  { mode: 'garbage', reason: 'SSIM_FAIL' },
  { mode: 'upscale', reason: 'TILE_FAIL' },
] as const;

for (const { mode, reason } of ATTACKS) {
  test(`Inject Rogue Worker: ${mode} → баннер ${reason}, W2 отрезан, джоб доходит до конца`, async ({ page }) => {
    test.skip(!LIVE, NEEDS_STAND);
    test.setTimeout(12 * 60_000);
    const errors = collectErrors(page);
    await page.goto('/studio');
    // Атака включается, когда идёт уже наш джоб (как в демо): режим W2 действует на его следующий кадр чьего
    // угодно джоба, и включённый заранее достался бы чужому джобу, если наш ещё в очереди.
    await startJob(page);
    await page.getByTestId('tab-workers').click();
    await page.getByTestId(`rogue-${mode}`).check();
    await page.getByTestId('rogue-inject').click();

    const banner = page.getByTestId('cb-banner');
    await expect(banner).toHaveAttribute('data-reason', reason, { timeout: 4 * 60_000 });
    await expect(page.getByTestId('cb-worker')).toContainText('W2');
    await expect(page.getByTestId('cb-loss')).toHaveText(/^\d+\.\d+$/);
    // W2 отрезан: строка воркера во вкладке Workers
    await expect(page.getByTestId('worker-w2')).toHaveAttribute('data-state', 'cut');

    await waitDone(page);

    if (mode === 'upscale') {
      // рядом два непустых увеличенных тайла: эталонный и вырезанный из расшифрованного кадра
      await page.locator('[data-testid^="frame-"]', { has: page.getByTestId('attempt-fail') }).first().click();
      await page.getByTestId('inspector-attempt-0').click();
      const checks = page.getByTestId('inspector-checks'); // проверки свёрнуты в строку итога
      if ((await checks.getAttribute('open')) === null) await checks.locator('> summary').click();
      await expect(page.getByTestId('inspector-tiles')).toBeVisible();
      expect(await painted(page, 'tile-ref')).toBe(true);
      expect(await painted(page, 'tile-crop')).toBe(true);
    }
    expect(errors, 'ошибки в Console').toEqual([]);
  });
}

test('Pause: остаток Artist показан, 10 с без новых оплат', async ({ page }) => {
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
  await page.waitForTimeout(2_000); // платежи в полёте завершаются
  const paid = await rows.count();
  await page.waitForTimeout(10_000);
  expect(await rows.count()).toBe(paid);
  await page.getByTestId('job-resume').click();
  await waitDone(page);
});
