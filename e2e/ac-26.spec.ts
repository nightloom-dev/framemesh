// AC-26: Replay works without a server and with real crypto (SPEC §9.4).
import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_RUN_DIR, HAS_RECORDING, recording, waitJobDone } from './fake-coordinator.ts';

/** Aborts every backend request and returns the list of them. */
async function blockBackend(page: Page): Promise<string[]> {
  const hits: string[] = [];
  await page.route(/\/(api|ws)\//, (r) => {
    hits.push(r.request().url());
    return r.abort();
  });
  await page.routeWebSocket(/\/ws\//, (ws) => {
    hits.push(ws.url());
    ws.close();
  });
  return hits;
}

test('recording plays in full without backend: CB, Inspector, SHA-256 match', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording (framemesh-920.7)');
  const hits = await blockBackend(page);
  await page.goto('/recording?speed=20');
  await expect(page.getByTestId('mode-badge')).toHaveText('Recording');
  await expect(page.getByTestId('cb-banner')).toHaveAttribute('data-reason', 'GCM_AUTH_FAIL', { timeout: 90_000 });
  await waitJobDone(page);
  await page.getByTestId('frame-0').click();
  await expect(page.getByTestId('inspector-sha-match')).toContainText('SHA-256 match ✓');
  expect(hits).toEqual([]);
});

test('tampered byte in a recording blob → GCM_AUTH_FAIL', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording (framemesh-920.7)');
  // the page plays the default recording: tamper with the blob of its frame 0
  const enc = recording(DEFAULT_RUN_DIR).events.find((e) => e.type === 'frame_encrypted' && e.k === 0);
  if (enc?.type !== 'frame_encrypted') throw new Error('recording has no frame_encrypted for frame 0');
  await blockBackend(page);
  await page.route(`**/blobs/${enc.payment_hash}.bin`, async (r) => {
    const body = await (await r.fetch()).body();
    body[Math.floor(body.length / 2)]! ^= 1;
    await r.fulfill({ contentType: 'application/octet-stream', body });
  });
  await page.goto('/recording?speed=20');
  await expect(page.getByTestId('frame-0')).toHaveAttribute('data-verdict', 'GCM_AUTH_FAIL', { timeout: 60_000 });
  // other frames are unaffected
  await expect(page.getByTestId('frame-1')).toHaveAttribute('data-verdict', 'PASS', { timeout: 60_000 });
});
