// AC-25: a browser/server verdict mismatch is visible on the frame (SPEC §4.5).
import { test, expect } from '@playwright/test';
import { FAKE_JOB, HAS_RECORDING, fakeCoordinator } from './fake-coordinator.ts';

test('verdict replaced in WS → mismatch warning on the frame', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording (framemesh-920.7)');
  // The server "lies" about frame 0: the real PASS is replaced with SSIM_FAIL.
  await fakeCoordinator(page, {
    mapEvent: (e) => (e.type === 'frame_verified' && e.k === 0 ? { ...e, verdict: 'SSIM_FAIL' } : e),
  });
  await page.goto(`/studio/${FAKE_JOB}`);
  const frame = page.getByTestId('frame-0');
  await expect(frame).toHaveAttribute('data-verdict', 'PASS', { timeout: 30_000 });
  await expect(frame.getByTestId('verdict-mismatch')).toBeVisible();
  // an honestly verified frame has no warning
  await expect(page.getByTestId('frame-1')).toHaveAttribute('data-verdict', 'PASS', { timeout: 30_000 });
  await expect(page.getByTestId('frame-1').getByTestId('verdict-mismatch')).toHaveCount(0);
});
