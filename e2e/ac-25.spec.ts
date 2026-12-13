// AC-25: расхождение вердиктов браузера и сервера видно на кадре (SPEC §4.5).
import { test, expect } from '@playwright/test';
import { FAKE_JOB, HAS_RECORDING, fakeCoordinator } from './fake-coordinator.ts';

test('подмена verdict в WS → предупреждение о расхождении на кадре', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи (framemesh-920.7)');
  test.fixme(true, 'таймлайн и проверка в браузере — framemesh-920.9');
  // Сервер «лжёт» про кадр 0: настоящий PASS заменён на SSIM_FAIL.
  await fakeCoordinator(page, {
    mapEvent: (e) => (e.type === 'frame_verified' && e.k === 0 ? { ...e, verdict: 'SSIM_FAIL' } : e),
  });
  await page.goto(`/?job=${FAKE_JOB}`);
  const frame = page.getByTestId('frame-0');
  await expect(frame).toHaveAttribute('data-verdict', 'PASS', { timeout: 30_000 });
  await expect(frame.getByTestId('verdict-mismatch')).toBeVisible();
  // у честно проверенного кадра предупреждения нет
  await expect(page.getByTestId('frame-1')).toHaveAttribute('data-verdict', 'PASS', { timeout: 30_000 });
  await expect(page.getByTestId('frame-1').getByTestId('verdict-mismatch')).toHaveCount(0);
});
