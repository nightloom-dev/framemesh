// AC-26: Replay работает без сервера и с настоящей криптой (SPEC §9.4).
import { test, expect, type Page } from '@playwright/test';
import { HAS_RECORDING, recording } from './fake-coordinator.ts';

/** Режет все обращения к backend и возвращает их список. */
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

async function playToEnd(page: Page) {
  const progress = page.getByTestId('job-progress');
  await expect(progress).toHaveAttribute('data-total', /^[1-9]\d*$/, { timeout: 30_000 });
  const total = (await progress.getAttribute('data-total'))!;
  await expect(progress).toHaveAttribute('data-done', total, { timeout: 90_000 });
}

test('запись проигрывается целиком без backend: CB, Inspector, SHA-256 match', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи (framemesh-920.7)');
  test.fixme(true, 'UI Replay: framemesh-920.9 (таймлайн), framemesh-hez.1 (Inspector), framemesh-hez.2 (CB)');
  const hits = await blockBackend(page);
  await page.goto('/?mode=replay&speed=20');
  await expect(page.getByTestId('mode-badge')).toHaveText('Replay');
  await expect(page.getByTestId('cb-banner')).toHaveAttribute('data-reason', 'GCM_AUTH_FAIL', { timeout: 90_000 });
  await playToEnd(page);
  await page.getByTestId('frame-0').click();
  await expect(page.getByTestId('inspector-sha-match')).toContainText('SHA-256 match ✓');
  expect(hits).toEqual([]);
});

test('подменённый байт в blob записи → GCM_AUTH_FAIL', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи (framemesh-920.7)');
  test.fixme(true, 'UI Replay: framemesh-920.9 (таймлайн)');
  const enc = recording().events.find((e) => e.type === 'frame_encrypted' && e.k === 0);
  if (enc?.type !== 'frame_encrypted') throw new Error('в записи нет frame_encrypted для кадра 0');
  await blockBackend(page);
  await page.route(`**/blobs/${enc.payment_hash}.bin`, async (r) => {
    const body = await (await r.fetch()).body();
    body[Math.floor(body.length / 2)]! ^= 1;
    await r.fulfill({ contentType: 'application/octet-stream', body });
  });
  await page.goto('/?mode=replay&speed=20');
  await expect(page.getByTestId('frame-0')).toHaveAttribute('data-verdict', 'GCM_AUTH_FAIL', { timeout: 60_000 });
  // остальные кадры не задеты
  await expect(page.getByTestId('frame-1')).toHaveAttribute('data-verdict', 'PASS', { timeout: 60_000 });
});
