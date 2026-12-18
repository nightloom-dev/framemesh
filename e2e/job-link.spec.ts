// Studio job link (`/studio/<id>`): a job the coordinator does not know and an invalid id show clear text
// instead of an empty screen (framemesh-ykp.25, framemesh-ykp.26). web has no DOM tests (ADR-0007), so they live here.
import { test, expect } from '@playwright/test';
import { recording } from './fake-coordinator.ts';

test('job unknown to the coordinator: text, one request, WS does not reconnect, reset button', async ({ page }) => {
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
  await page.goto('/studio/nosuchjob123');
  await expect(page.getByTestId('session-error')).toHaveText('Job not found: it may have been forgotten after a stand restart.');
  // a minute later: without the stop on 404 the socket would reconnect every second
  await page.clock.fastForward(60_000);
  expect(gets).toHaveLength(1);
  expect(sockets).toBeLessThanOrEqual(1);

  await page.getByTestId('job-reset').click();
  await expect(page).toHaveURL(/\/studio$/);
  await expect(page.getByTestId('session-error')).toHaveCount(0);
  await expect(page.getByTestId('job-reset')).toHaveCount(0);
  await expect(page.getByTestId('scene-picker')).toBeVisible();
});

test('invalid id in the link: error text, no job requests, no reset button', async ({ page }) => {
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
  await page.goto('/studio/..%2Fx');
  await expect(page.getByTestId('session-error')).toHaveText('Invalid job id "../x": use letters, digits, - and _ (up to 64 characters)');
  await expect(page.getByTestId('job-reset')).toHaveCount(0);
  expect(hits).toEqual([]);
});
