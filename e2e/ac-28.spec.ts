// AC-28: ноль ошибок в Console (SPEC §9.3). Часть Replay; живой флоу AC-23 проверяется против стенда.
import { test, expect } from '@playwright/test';
import { HAS_RECORDING, waitJobDone } from './fake-coordinator.ts';

test('Replay, Inspector и /guide — без ошибок в Console', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи (framemesh-920.7)');
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  // Настоящий сервер отвечает на отсутствующий файл 404, и браузер пишет ошибку в Console; preview отдаёт
  // вместо него html с кодом 200. Ловим оба вида: ни одного запроса к тому, чего нет.
  const asked: string[] = [];
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    asked.push(path);
    const stub = path.startsWith('/replay/') && (r.headers()['content-type'] ?? '').includes('text/html');
    if (r.status() >= 400 || stub) errors.push(`${r.status()} ${path}`);
  });
  await page.goto('/?mode=replay&speed=20');
  await waitJobDone(page);
  await page.getByTestId('frame-0').click();
  await expect(page.getByTestId('inspector-sha-match')).toBeVisible();
  // наличие файлов результата Studio берёт из index.json (ADR-0009 п. 7): один запрос, без проб output.*
  expect(asked.filter((p) => p === '/replay/index.json')).toHaveLength(1);
  expect(asked.filter((p) => /\/output\.[a-z0-9]+$/.test(p))).toEqual([]);
  await page.goto('/guide');
  await expect(page.getByTestId('guide')).toBeVisible();
  expect(errors).toEqual([]);
});
