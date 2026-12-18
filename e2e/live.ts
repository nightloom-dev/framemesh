// Общее для живых UI-сценариев (AC-23, AC-24): они идут только против стенда (E2E_BASE_URL — адрес Studio).
import { expect, type Page } from '@playwright/test';

export const LIVE = !!process.env.E2E_BASE_URL;
export const NEEDS_STAND = 'нужен стенд: E2E_BASE_URL — адрес Studio';
/** A-7: атака upscale стабильно доходит до тайла только на этой сцене. */
export const SCENE = 'neon-fiber-crystal';

/** Ошибки Console и страницы за сценарий (AC-28). */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

/** Записывает смены data-state ячеек таймлайна в window.__states[testid]: быстрые переходы иначе не поймать. */
export async function recordFrameStates(page: Page) {
  await page.addInitScript(() => {
    const states: Record<string, string[]> = ((window as unknown as { __states: Record<string, string[]> }).__states = {});
    const note = (el: Element) => {
      const id = el.getAttribute('data-testid');
      const state = el.getAttribute('data-state');
      if (!id?.startsWith('frame-') || !state) return;
      const list = (states[id] ??= []);
      if (list.at(-1) !== state) list.push(state);
    };
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') note(r.target as Element);
        for (const n of r.addedNodes) if (n instanceof Element) [n, ...n.querySelectorAll('[data-state]')].forEach(note);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
  });
}

export const frameStates = (page: Page, k: number) =>
  page.evaluate((id) => (window as unknown as { __states: Record<string, string[]> }).__states[id] ?? [], `frame-${k}`);

/**
 * Запускает джоб демо-сцены кликом и ждёт первого назначенного кадра. На общем стенде перед нашим джобом может
 * идти чужой (24 кадра на Pudge — около 3 минут), поэтому в очереди ждём долго. Возвращает, сколько миллисекунд
 * прошло от статуса running до первого кадра: 5 с из AC-23 проверяет его сценарий.
 */
export async function startJob(page: Page): Promise<number> {
  await page.getByTestId(`scene-${SCENE}`).click();
  await page.getByTestId('render-start').click();
  await expect(page.getByTestId('job-status')).toHaveText('running', { timeout: 5 * 60_000 });
  const running = Date.now();
  await expect(page.getByTestId('frame-0')).toBeVisible({ timeout: 60_000 });
  return Date.now() - running;
}

/** Джоб дошёл до конца, все кадры проверены браузером. */
export async function waitDone(page: Page, timeout = 6 * 60_000) {
  await expect(page.getByTestId('job-status')).toHaveText('complete', { timeout });
  const progress = page.getByTestId('job-progress');
  await expect(progress).toHaveAttribute('data-done', (await progress.getAttribute('data-total'))!, { timeout: 30_000 });
}

/** canvas нарисован: есть хотя бы один ненулевой цветовой байт. */
export const painted = (page: Page, testid: string) =>
  page.getByTestId(testid).evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    return d.some((v, i) => i % 4 !== 3 && v !== 0);
  });

/**
 * После сценария: упавший сценарий оставляет джоб на стенде — следующий встал бы за ним в очередь, а его атака
 * досталась бы чужому джобу. Отменяем кнопкой Studio.
 */
export async function cancelLeftover(page: Page) {
  const cancel = page.getByTestId('job-cancel');
  // count() не ждёт: у пропущенного сценария страница пустая
  if (!(await cancel.count()) || !(await cancel.isEnabled())) return;
  await cancel.click();
  // стенд подтвердил: без этого следующий сценарий стартует, пока прежний джоб ещё занимает воркеров
  await expect(page.getByTestId('job-status')).toHaveText(/stopped|complete|failed/, { timeout: 30_000 });
}
