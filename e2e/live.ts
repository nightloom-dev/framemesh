// Shared by the live UI scenarios (AC-23, AC-24): they run only against a stand (E2E_BASE_URL is the Studio address).
import { expect, type Page } from '@playwright/test';

export const LIVE = !!process.env.E2E_BASE_URL;
export const NEEDS_STAND = 'needs a stand: E2E_BASE_URL is the Studio address';
/** A-7: the upscale attack reliably reaches the tile check only on this scene. */
export const SCENE = 'neon-fiber-crystal';

/** Console and page errors during a scenario (AC-28). */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

/** Records data-state changes of timeline cells into window.__states[testid]: fast transitions cannot be caught otherwise. */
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
 * Starts a demo-scene job by click and waits for the first assigned frame. On the shared stand someone else's job may
 * run before ours (24 frames on Pudge, about 3 minutes), so the queue wait is long. Returns the milliseconds from the
 * running status to the first frame: the AC-23 scenario checks the 5 s limit.
 */
export async function startJob(page: Page): Promise<number> {
  await page.getByTestId(`scene-${SCENE}`).click();
  await page.getByTestId('render-start').click();
  await expect(page.getByTestId('job-status')).toHaveText('running', { timeout: 5 * 60_000 });
  const running = Date.now();
  await expect(page.getByTestId('frame-0')).toBeVisible({ timeout: 60_000 });
  return Date.now() - running;
}

/** The job reached the end and the browser verified every frame. */
export async function waitDone(page: Page, timeout = 6 * 60_000) {
  await expect(page.getByTestId('job-status')).toHaveText('complete', { timeout });
  const progress = page.getByTestId('job-progress');
  await expect(progress).toHaveAttribute('data-done', (await progress.getAttribute('data-total'))!, { timeout: 30_000 });
}

/** The canvas is painted: at least one non-zero color byte. */
export const painted = (page: Page, testid: string) =>
  page.getByTestId(testid).evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    return d.some((v, i) => i % 4 !== 3 && v !== 0);
  });

/**
 * After a scenario: a failed scenario leaves its job on the stand; the next one would queue behind it, and its attack
 * would hit someone else's job. Cancel it with the Studio button.
 */
export async function cancelLeftover(page: Page) {
  const cancel = page.getByTestId('job-cancel');
  // count() does not wait: a skipped scenario has an empty page
  if (!(await cancel.count()) || !(await cancel.isEnabled())) return;
  await cancel.click();
  // the stand confirmed: otherwise the next scenario starts while the previous job still holds the workers
  await expect(page.getByTestId('job-status')).toHaveText(/stopped|complete|failed/, { timeout: 30_000 });
}
