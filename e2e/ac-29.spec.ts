// AC-29: вёрстка на 1440×900, 1280×720 и 375×812 (SPEC §9.3). Скриншоты — в артефактах теста.
import { test, expect, type Page } from '@playwright/test';
import { HAS_RECORDING } from './fake-coordinator.ts';

const SIZES = [
  [1440, 900],
  [1280, 720],
  [375, 812],
] as const;
const AREAS = ['topology-bar', 'timeline', 'inspector', 'rogue-panel', 'job-controls'];

async function expectNoHorizontalScroll(page: Page) {
  const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scroll).toBeLessThanOrEqual(client!);
}

for (const [width, height] of SIZES) {
  test(`вёрстка ${width}×${height}: без горизонтального скролла и наложений`, async ({ page }, info) => {
    test.fixme(!HAS_RECORDING, 'нет синтетической записи (framemesh-920.7)');
    test.fixme(true, 'UI: framemesh-920.8, 920.9, hez.1–hez.4; /guide — M3');
    await page.setViewportSize({ width, height });
    await page.goto('/?mode=replay&speed=20');
    // джоб идёт: хотя бы один кадр проверен
    await expect(page.getByTestId('job-progress')).toHaveAttribute('data-done', /^[1-9]\d*$/, { timeout: 60_000 });
    await info.attach(`studio-${width}x${height}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    await expectNoHorizontalScroll(page);

    if (width >= 1280) {
      const boxes = [];
      for (const id of AREAS) {
        const area = page.getByTestId(id);
        await expect(area).toBeVisible();
        boxes.push({ id, ...(await area.boundingBox())! });
      }
      for (const a of boxes) {
        for (const b of boxes) {
          if (a.id >= b.id) continue;
          const apart = a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1;
          expect(apart, `${a.id} пересекается с ${b.id}`).toBe(true);
        }
      }
    }
    // числа и хэши не вылезают из своих элементов
    const overflowing = await page.locator('.num').evaluateAll((els) =>
      els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
    );
    expect(overflowing).toEqual([]);

    await page.goto('/guide');
    await expect(page.getByTestId('guide')).toBeVisible();
    await info.attach(`guide-${width}x${height}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    await expectNoHorizontalScroll(page);
  });
}
