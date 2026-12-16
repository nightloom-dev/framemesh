// Ссылка Studio на джоб (`/app/renders/<id>`): джоб, которого coordinator не знает, и негодный id — понятный текст
// вместо пустого экрана (framemesh-ykp.25, framemesh-ykp.26). DOM-тестов в web нет (ADR-0007) — держим здесь.
import { test, expect } from '@playwright/test';
import { recording } from './fake-coordinator.ts';

test('джоб, которого coordinator не знает: текст, один запрос, WS не переподключается, кнопка сброса', async ({ page }) => {
  const gets: string[] = [];
  let sockets = 0;
  await page.route('**/api/network', (r) => r.fulfill({ json: recording().manifest.network }));
  await page.route(/\/api\/jobs\/[^/]+$/, (r) => {
    gets.push(r.request().url());
    return r.fulfill({ status: 404, json: { error: 'not_found' } });
  });
  await page.routeWebSocket(/\/ws\/jobs\//, (ws) => {
    sockets++;
    ws.close();
  });
  await page.clock.install();
  await page.goto('/app/renders/nosuchjob123');
  await expect(page.getByTestId('session-error')).toHaveText('Job not found: it may have been forgotten after a stand restart.');
  // минута спустя: без 404-остановки сокет переподключался бы раз в секунду
  await page.clock.fastForward(60_000);
  expect(gets).toHaveLength(1);
  expect(sockets).toBeLessThanOrEqual(1);

  await page.getByTestId('job-reset').click();
  await expect(page).toHaveURL(/\/app\/new$/);
  await expect(page.getByTestId('session-error')).toHaveCount(0);
  await expect(page.getByTestId('job-reset')).toHaveCount(0);
  await expect(page.getByTestId('scene-picker')).toBeVisible();
});

test('негодный id в ссылке: текст об ошибке, запросов к джобу нет, кнопки сброса нет', async ({ page }) => {
  const hits: string[] = [];
  await page.route('**/api/network', (r) => r.fulfill({ json: recording().manifest.network }));
  await page.route(/\/(api|ws)\/jobs\//, (r) => {
    hits.push(r.request().url());
    return r.abort();
  });
  await page.routeWebSocket(/\/ws\/jobs\//, (ws) => {
    hits.push(ws.url());
    ws.close();
  });
  await page.goto('/app/renders/..%2Fx');
  await expect(page.getByTestId('session-error')).toHaveText('Invalid job id "../x": use letters, digits, - and _ (up to 64 characters)');
  await expect(page.getByTestId('job-reset')).toHaveCount(0);
  expect(hits).toEqual([]);
});
