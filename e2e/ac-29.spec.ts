// AC-29: вёрстка на 1440×900, 1280×720 и 375×812 (SPEC §9.3). Скриншоты — в артефактах теста.
import { test, expect, type Page } from '@playwright/test';
import { HAS_RECORDING, recording, waitJobDone } from './fake-coordinator.ts';

const SIZES = [
  [1440, 900],
  [1280, 720],
  [375, 812],
] as const;
const PAGES = [
  ['/', 'page-landing'],
  ['/studio', 'page-studio'],
  ['/renders', 'page-renders'],
  ['/network', 'page-network'],
  ['/addon', 'page-addon'],
  ['/guide', 'guide'],
] as const;
const AREAS = ['job-controls', 'timeline', 'inspector'];

async function expectNoHorizontalScroll(page: Page) {
  const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scroll).toBeLessThanOrEqual(client!);
}

/** числа и хэши не вылезают из своих элементов */
async function expectNumsFit(page: Page) {
  const overflowing = await page.locator('.num').evaluateAll((els) =>
    els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
  );
  expect(overflowing).toEqual([]);
}

for (const [width, height] of SIZES) {
  test(`вёрстка ${width}×${height}: без горизонтального скролла и наложений`, async ({ page }, info) => {
    test.fixme(!HAS_RECORDING, 'нет синтетической записи (framemesh-920.7)');
    await page.setViewportSize({ width, height });
    await page.goto('/recording?speed=20');
    // запись проиграна до конца: страница больше не растёт, замер не гоняется с отрисовкой
    await waitJobDone(page);
    // кадр выбран: Inspector занимает место в сетке только тогда
    await page.getByTestId('frame-0').click();
    await expect(page.getByTestId('inspector')).toBeVisible();
    await info.attach(`studio-${width}x${height}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    await expectNoHorizontalScroll(page);

    if (width >= 1280) {
      for (const id of AREAS) await expect(page.getByTestId(id)).toBeVisible();
      // все области одним замером: по одной их нельзя — страница может сдвинуться между замерами
      const boxes = await page.evaluate(
        (ids) =>
          ids.map((id) => {
            const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
            return { id, x: r.x, y: r.y, width: r.width, height: r.height };
          }),
        AREAS,
      );
      for (const a of boxes) {
        for (const b of boxes) {
          if (a.id >= b.id) continue;
          const apart = a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1;
          expect(apart, `${a.id} пересекается с ${b.id}`).toBe(true);
        }
      }
    }
    await expectNumsFit(page);
    // Log — вкладка правой колонки
    await page.getByTestId('tab-log').click();
    await expect(page.getByTestId('payment-log')).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByTestId('tab-workers').click();
    await expect(page.getByTestId('worker-w2')).toBeVisible();
    await expectNoHorizontalScroll(page);

    // остальные страницы сайта; сеть стенда подменена: страницы приложения её запрашивают
    await page.route('**/api/network', (r) => r.fulfill({ json: recording().manifest.network }));
    for (const [path, testid] of PAGES) {
      await page.goto(path);
      await expect(page.getByTestId(testid)).toBeVisible();
      await info.attach(`${testid}-${width}x${height}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
      await expectNoHorizontalScroll(page);
      await expectNumsFit(page); // баланс чипа Channel виден в шапке
    }
    // поповер Channel целиком в окне (на 375 px чип слева, поповер не уходит за край)
    await page.getByTestId('channel-chip').click();
    const pop = (await page.getByTestId('channel-popover').boundingBox())!;
    expect(pop.x).toBeGreaterThanOrEqual(0);
    expect(pop.x + pop.width).toBeLessThanOrEqual(width);
  });
}
