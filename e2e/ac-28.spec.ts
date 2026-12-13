// AC-28: ноль ошибок в Console (SPEC §9.3). Часть Replay; живой флоу AC-23 проверяется против стенда.
import { test, expect } from '@playwright/test';
import { HAS_RECORDING } from './fake-coordinator.ts';

test('Replay, Inspector и /guide — без ошибок в Console', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи (framemesh-920.7)');
  test.fixme(true, 'UI Replay: framemesh-920.9, framemesh-hez.1; /guide — M3');
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/?mode=replay&speed=20');
  const progress = page.getByTestId('job-progress');
  await expect(progress).toHaveAttribute('data-total', /^[1-9]\d*$/, { timeout: 30_000 });
  await expect(progress).toHaveAttribute('data-done', (await progress.getAttribute('data-total'))!, { timeout: 90_000 });
  await page.getByTestId('frame-0').click();
  await expect(page.getByTestId('inspector-sha-match')).toBeVisible();
  await page.goto('/guide');
  await expect(page.getByTestId('guide')).toBeVisible();
  expect(errors).toEqual([]);
});
