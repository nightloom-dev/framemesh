// AC-27: страница /guide (SPEC §9.2, §11) — на собранной Studio, без backend.
import { test, expect } from '@playwright/test';

test('/guide: 5 шагов с чекбоксами, Real vs Simulated, метрики, add-on', async ({ page, request }) => {
  await page.goto('/guide');
  for (let i = 1; i <= 5; i++) await expect(page.getByTestId(`guide-step-${i}`).getByRole('checkbox')).toBeVisible();
  // отметка переживает перезагрузку
  await page.getByTestId('guide-step-2').getByRole('checkbox').check();
  await page.reload();
  await expect(page.getByTestId('guide-step-2').getByRole('checkbox')).toBeChecked();
  await expect(page.getByTestId('guide-step-1').getByRole('checkbox')).not.toBeChecked();

  // все строки таблицы SPEC §11 (11 компонентов)
  await expect(page.getByTestId('real-vs-simulated').locator('tbody tr')).toHaveCount(11);

  // метрики записи по умолчанию: четыре этапа с числами или прочерком, не пустая таблица
  const rows = page.getByTestId('metrics-table').locator('tbody tr');
  await expect(page.getByTestId('metrics-run')).toContainText(/\S/);
  for (const stage of ['Render', 'Encrypt', 'Payment', 'Verify']) {
    await expect(rows.filter({ hasText: stage }).first().locator('td.num').first()).toHaveText(/^(\d+|—)$/);
  }
  await expect(rows.filter({ hasText: 'Success rate' })).toContainText(/\d+(\.\d+)?%/);

  // шаги add-on: адрес для вставки в Coordinator URL — origin страницы
  await expect(page.getByTestId('addon-steps')).toContainText(new URL(page.url()).origin);

  // ссылка на add-on отдаёт .py с кодом 200
  const href = await page.getByTestId('addon-link').getAttribute('href');
  const res = await request.get(href!);
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain('bl_info');
});
