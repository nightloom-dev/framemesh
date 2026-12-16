// AC-22: до оплаты по сети идёт только шифротекст (SPEC §4.6, §9.1).
// Без стенда — против подменного coordinator (запись synthetic); с E2E_BASE_URL — живой джоб (M2).
import { test, expect } from '@playwright/test';
import { decryptFrame } from '@framemesh/protocol';
import { FAKE_JOB, HAS_RECORDING, fakeCoordinator, waitJobDone } from './fake-coordinator.ts';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

/** Энтропия Шеннона, бит на байт. */
function entropy(bytes: Uint8Array): number {
  const counts = new Array<number>(256).fill(0);
  for (const b of bytes) counts[b]!++;
  return -counts.reduce((h, c) => (c ? h + (c / bytes.length) * Math.log2(c / bytes.length) : h), 0);
}

test('blob — шифротекст, refs только после оплаты, кадр проявляется после preimage', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи');
  test.fixme(!!process.env.E2E_BASE_URL, 'живой джоб против стенда — M2 (нужен стенд и POST /api/jobs)');
  const fake = await fakeCoordinator(page);
  const blobs = new Map<string, Uint8Array>();
  page.on('response', async (r) => {
    const url = new URL(r.url());
    if (!/^\/api\/frames\//.test(url.pathname) || r.status() !== 200) return;
    expect(r.headers()['content-type']).toContain('application/octet-stream');
    blobs.set(url.searchParams.get('h') ?? '', new Uint8Array(await r.body()));
  });

  await page.goto(`/app/renders/${FAKE_JOB}`);
  await waitJobDone(page);
  await expect(page.getByTestId('job-progress')).toHaveAttribute('data-total', String(fake.manifest.frames));

  // 1. всё, что отдали как кадр, — шифротекст
  expect(blobs.size).toBeGreaterThan(0);
  for (const [h, body] of blobs) {
    expect([...body.slice(0, 4)], `blob ${h} начинается с сигнатуры PNG`).not.toEqual(PNG_SIGNATURE);
    expect(entropy(body), `энтропия blob ${h}`).toBeGreaterThanOrEqual(7.9);
  }
  // 2. эталон и тайл не запрашивались до frame_paid своего кадра
  expect(fake.refsRequests.length).toBeGreaterThan(0);
  expect(fake.refsRequests.filter((r) => !r.paid)).toEqual([]);
  // 3. preimage кадра не встречается в WS раньше его frame_paid
  const seen: string[] = [];
  for (const e of fake.sent) {
    if (e.type === 'frame_paid') expect(seen.join('\n')).not.toContain(e.preimage.slice(2));
    seen.push(JSON.stringify(e));
  }
  // 4. после оплаты: длина blob = длина расшифрованного PNG + 16, canvas кадра непустой
  const hashes = new Map<number, string>();
  let checked = 0;
  for (const e of fake.sent) {
    if (e.type === 'frame_encrypted') hashes.set(e.k, e.payment_hash);
    if (e.type !== 'frame_paid') continue;
    const enc = fake.sent.findLast((x) => x.type === 'frame_encrypted' && x.k === e.k && x.payment_hash === hashes.get(e.k));
    const body = blobs.get(hashes.get(e.k) ?? '');
    if (enc?.type !== 'frame_encrypted' || !body) continue;
    const png = await decryptFrame(body, e.preimage, enc.nonce, enc.aad);
    if (!png) continue; // попытка W2 с чужим ключом — GCM_AUTH_FAIL, расшифровки нет
    expect(body.length).toBe(png.length + 16);
    checked++;
  }
  expect(checked).toBeGreaterThanOrEqual(12);
  const painted = await page.getByTestId('frame-0').locator('canvas').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    return d.some((v, i) => i % 4 !== 3 && v !== 0);
  });
  expect(painted).toBe(true);
});
