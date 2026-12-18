// AC-28: zero errors in Console (SPEC §9.3). Replay part; the live AC-23 flow is checked against the stand.
import { test, expect } from '@playwright/test';
import { HAS_RECORDING, recording, waitJobDone } from './fake-coordinator.ts';

test('Replay, Inspector and /guide without errors in Console', async ({ page, request }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording (framemesh-920.7)');
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  // A real server answers a missing file with 404 and the browser logs an error in Console; preview serves
  // html with code 200 instead. Catch both: not a single request for something that does not exist.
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
  await page.locator('[data-testid="inspector-checks"] > summary').click(); // checks are collapsed into a summary line
  await expect(page.getByTestId('inspector-sha-match')).toBeVisible();
  // Studio learns which result files exist from index.json (ADR-0009 item 7): one request, no output.* probes
  expect(asked.filter((p) => p === '/replay/index.json')).toHaveLength(1);
  expect(asked.filter((p) => /\/output\.[a-z0-9]+$/.test(p))).toEqual([]);
  // the Output panel in Replay shows exactly the files from the index, not "PASS frames exist, so a video exists"
  const index = (await (await request.get('/replay/index.json')).json()) as { default: string; outputs?: Record<string, string[]> };
  const files = index.outputs?.[index.default] ?? [];
  for (const f of ['mp4', 'zip']) await expect(page.getByTestId(`download-${f}`)).toHaveCount(files.includes(f) ? 1 : 0);
  // the player appears on the Play button; without mp4 in the recording the button is disabled
  if (files.includes('mp4')) await page.getByTestId('play-button').click();
  else await expect(page.getByTestId('play-button')).toBeDisabled();
  await expect(page.getByTestId('output-video')).toHaveCount(files.includes('mp4') ? 1 : 0);
  // the header (Channel chip) on /guide requests the stand network: stub it, as in AC-29
  await page.route('**/api/network', (r) => r.fulfill({ json: recording().manifest.network }));
  await page.goto('/guide');
  await expect(page.getByTestId('guide')).toBeVisible();
  expect(errors).toEqual([]);
});
