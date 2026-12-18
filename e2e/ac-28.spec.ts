// AC-28: ноль ошибок в Console (SPEC §9.3). Часть Replay; живой флоу AC-23 проверяется против стенда.
import { test, expect } from '@playwright/test';
import { HAS_RECORDING, recording, waitJobDone } from './fake-coordinator.ts';

test('Replay, Inspector и /guide — без ошибок в Console', async ({ page, request }) => {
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
  await page.goto('/recording?speed=20');
  await waitJobDone(page);
  await page.getByTestId('frame-0').click();
  await page.locator('[data-testid="inspector-checks"] > summary').click(); // проверки свёрнуты в строку итога
  await expect(page.getByTestId('inspector-sha-match')).toBeVisible();
  // наличие файлов результата Studio берёт из index.json (ADR-0009 п. 7): один запрос, без проб output.*
  expect(asked.filter((p) => p === '/replay/index.json')).toHaveLength(1);
  expect(asked.filter((p) => /\/output\.[a-z0-9]+$/.test(p))).toEqual([]);
  // панель Output в Replay показывает ровно файлы из индекса, а не «есть PASS-кадры — есть видео»
  const index = (await (await request.get('/replay/index.json')).json()) as { default: string; outputs?: Record<string, string[]> };
  const files = index.outputs?.[index.default] ?? [];
  for (const f of ['mp4', 'zip']) await expect(page.getByTestId(`download-${f}`)).toHaveCount(files.includes(f) ? 1 : 0);
  // плеер появляется по кнопке Play; без mp4 в записи кнопка выключена
  if (files.includes('mp4')) await page.getByTestId('play-button').click();
  else await expect(page.getByTestId('play-button')).toBeDisabled();
  await expect(page.getByTestId('output-video')).toHaveCount(files.includes('mp4') ? 1 : 0);
  // шапка (чип Channel) на /guide просит сеть стенда: подменяем, как в AC-29
  await page.route('**/api/network', (r) => r.fulfill({ json: recording().manifest.network }));
  await page.goto('/guide');
  await expect(page.getByTestId('guide')).toBeVisible();
  expect(errors).toEqual([]);
});
