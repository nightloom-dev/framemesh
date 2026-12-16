// AC-23: живой флоу в UI (SPEC §9.1, §6.2) — против стенда; заодно AC-28 на живом флоу (0 ошибок в Console).
import { test, expect } from '@playwright/test';
import { cancelLeftover, collectErrors, frameStates, LIVE, NEEDS_STAND, recordFrameStates, startJob, waitDone } from './live.ts';

test.afterEach(({ page }) => cancelLeftover(page));

/** Длительность MP4 в секундах из бокса mvhd: Chromium из Playwright не декодирует H.264, а размер файла ничего не доказывает. */
function mp4Duration(file: Buffer): number {
  const at = file.indexOf('mvhd');
  if (at < 0) return 0;
  const v1 = file[at + 4] === 1;
  const timescale = file.readUInt32BE(at + (v1 ? 24 : 16));
  const duration = v1 ? Number(file.readBigUInt64BE(at + 28)) : file.readUInt32BE(at + 20);
  return timescale ? duration / timescale : 0;
}

/** Имена записей ZIP из центрального каталога. */
function zipNames(file: Buffer): string[] {
  const names: string[] = [];
  for (let at = file.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0; at = file.indexOf('PK\x01\x02', at + 46, 'latin1')) {
    names.push(file.subarray(at + 46, at + 46 + file.readUInt16LE(at + 28)).toString());
  }
  return names;
}

test('живой флоу: сцена → мозаика → кадры → Inspector → видео и ZIP', async ({ page, request }) => {
  test.skip(!LIVE, NEEDS_STAND);
  test.setTimeout(12 * 60_000);
  const errors = collectErrors(page);
  await recordFrameStates(page);
  await page.goto('/app/network');

  // Topology: 5 нод, балансы, ссылки на funding tx
  for (const role of ['artist', 'hub', 'w1', 'w2', 'w3']) await expect(page.getByTestId(`node-${role}`)).toBeVisible();
  await expect(page.getByTestId('channel-artist-hub')).toContainText(/\d/);
  await expect(page.getByTestId('funding-link').first()).toHaveAttribute('href', /^https:\/\/\S+0x[0-9a-f]{64}$/);

  await page.goto('/app/new');
  // мягкая проверка: при медленном первом кадре остальной флоу всё равно проходит до конца, а сценарий красный
  expect.soft(await startJob(page), 'первый frame_assigned ≤ 5 с после running, мс').toBeLessThanOrEqual(5_000);
  await waitDone(page);
  const total = Number(await page.getByTestId('job-progress').getAttribute('data-total'));
  expect(total).toBeGreaterThan(0);
  expect(new URL(page.url()).pathname).toMatch(/^\/app\/renders\/[\w-]+$/);

  // кадр сначала мозаика шифротекста, затем изображение
  const states = await frameStates(page, 0);
  expect(states.indexOf('encrypted'), `состояния кадра 0: ${states}`).toBeGreaterThanOrEqual(0);
  expect(states.indexOf('verified')).toBeGreaterThan(states.indexOf('encrypted'));

  // Inspector: все поля §9.1 и SHA-256 match
  await page.getByTestId('frame-0').click();
  for (const field of ['invoice', 'payment-hash', 'preimage', 'worker', 'ssim', 'tile-score', 'payment-ms']) {
    await expect(page.getByTestId(`inspector-${field}`), field).toContainText(/\S/);
  }
  await expect(page.getByTestId('inspector-preimage')).toContainText(/0x[0-9a-f]{8}/);
  await expect(page.getByTestId('inspector-verdict')).toContainText('PASS');
  await expect(page.getByTestId('inspector-sha-match')).toContainText('✓');

  // видео и ZIP
  const mp4 = await request.get((await page.getByTestId('download-mp4').getAttribute('href'))!);
  expect(mp4.status(), 'output.mp4').toBe(200);
  expect(mp4Duration(await mp4.body())).toBeGreaterThan(0);
  const zip = await request.get((await page.getByTestId('download-zip').getAttribute('href'))!);
  expect(zip.status(), 'output.zip').toBe(200);
  expect(zipNames(await zip.body()).filter((n) => n.endsWith('.png'))).toHaveLength(total);

  expect(errors, 'ошибки в Console (AC-28)').toEqual([]);
});

test('Anchor: ссылка на Explorer с tx_hash, статус доходит до committed', async ({ page, request }) => {
  test.skip(!LIVE, NEEDS_STAND);
  test.setTimeout(15 * 60_000);
  const net = (await (await request.get('/api/network')).json()) as { simulated?: boolean };
  test.skip(net.simulated === true, 'L1 есть только на стенде с настоящей сетью');
  await page.goto('/app/new');
  await startJob(page);
  await waitDone(page);
  await page.getByTestId('anchor-button').click();
  await expect(page.getByTestId('anchor-link')).toHaveAttribute('href', /^https:\/\/pudge\.explorer\.nervos\.org\/transaction\/0x[0-9a-f]{64}$/, { timeout: 120_000 });
  await expect(page.getByTestId('anchor-status')).toHaveText('committed', { timeout: 4 * 60_000 });
  // после перезагрузки вкладки anchor восстанавливается из JobInfo
  await page.reload();
  await expect(page.getByTestId('anchor-status')).toHaveText('committed', { timeout: 60_000 });
});
