// AC-33: site structure (SPEC §9.1, ADR-0023), on the built Studio (vite preview) and the fake coordinator.
import { test, expect, type Page } from '@playwright/test';
import { FAKE_JOB, HAS_RECORDING, fakeCoordinator, waitJobDone } from './fake-coordinator.ts';

const errorsOf = (page: Page) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
};

test('/: landing page, Studio from it; header tabs and Guide without a page reload', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording');
  await fakeCoordinator(page);
  const errors = errorsOf(page);
  await page.goto('/');
  await expect(page.getByTestId('page-landing')).toBeVisible();
  await page.getByTestId('landing-open-studio').click();
  await expect(page).toHaveURL(/\/studio$/);
  await expect(page.getByTestId('page-studio')).toBeVisible();

  // the same badge element: the page did not reload
  await page.getByTestId('mode-badge').evaluate((el) => ((el as unknown as { __same: boolean }).__same = true));
  const menu = page.getByTestId('app-nav');
  for (const [label, path, testid] of [
    ['Renders', '/renders', 'page-renders'],
    ['Fleet & Network', '/network', 'page-network'],
    ['Add-on', '/addon', 'page-addon'],
    ['Studio', '/studio', 'page-studio'],
  ] as const) {
    await menu.getByRole('link', { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByTestId(testid)).toBeVisible();
    await expect(menu.getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page');
    expect(await page.getByTestId('mode-badge').evaluate((el) => (el as unknown as { __same?: boolean }).__same), `${path}: mode badge is the same element`).toBe(true);
  }
  await page.getByTestId('nav-guide').click();
  await expect(page).toHaveURL(/\/guide$/);
  await expect(page.getByTestId('guide')).toBeVisible();
  expect(await page.getByTestId('mode-badge').evaluate((el) => (el as unknown as { __same?: boolean }).__same), '/guide: same element').toBe(true);
  // going back in history also without a reload
  await page.goBack();
  await expect(page.getByTestId('page-studio')).toBeVisible();
  expect(await page.getByTestId('mode-badge').evaluate((el) => (el as unknown as { __same?: boolean }).__same)).toBe(true);
  expect(errors).toEqual([]);
});

test('Studio tab leads to the last Studio screen; Channel chip opens a popover without Top up and Close', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording');
  await fakeCoordinator(page);
  await page.goto(`/studio/${FAKE_JOB}`);
  await expect(page.getByTestId('page-studio')).toBeVisible();
  const menu = page.getByTestId('app-nav');
  await menu.getByRole('link', { name: 'Renders' }).click();
  await expect(menu.getByRole('link', { name: 'Studio' })).toHaveAttribute('href', `/studio/${FAKE_JOB}`);

  await page.getByTestId('channel-chip').click();
  const pop = page.getByTestId('channel-popover');
  await expect(pop).toContainText('Your side');
  await expect(pop).toContainText('Hub side');
  await expect(pop).toContainText('Capacity');
  await expect(pop.getByRole('button', { name: /top up|close channel/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
});

test('old links are redirected, unknown path is Not found', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording');
  await fakeCoordinator(page);
  await page.goto('/?mode=replay&speed=20');
  await expect(page).toHaveURL(/\/recording\?speed=20$/);
  await expect(page.getByTestId('mode-badge')).toHaveText('Recording');
  await page.goto('/app/replay');
  await expect(page).toHaveURL(/\/recording$/);

  await page.goto(`/?job=${FAKE_JOB}`);
  await expect(page).toHaveURL(new RegExp(`/studio/${FAKE_JOB}$`));
  await expect(page.getByTestId('page-studio')).toBeVisible();
  await page.goto(`/app/renders/${FAKE_JOB}`);
  await expect(page).toHaveURL(new RegExp(`/studio/${FAKE_JOB}$`));

  await page.goto('/app');
  await expect(page).toHaveURL(/\/studio$/);

  await page.goto('/?job=..%2Fx');
  await expect(page).toHaveURL(/\/renders$/);

  await page.goto('/no/such/page');
  await expect(page.getByTestId('page-not-found')).toBeVisible();
  await page.getByTestId('page-not-found').getByRole('link', { name: 'Open the Studio' }).click();
  await expect(page.getByTestId('page-studio')).toBeVisible();
});

test('/api unavailable: /studio shows a single "stand offline" state with a link to the recording', async ({ page }) => {
  await page.route('**/api/**', (r) => r.abort());
  await page.addInitScript(() => localStorage.setItem('framemesh.renders', JSON.stringify([{ job_id: 'old-job', scene: 'upload', created_at: '2026-12-16T10:42:30Z' }])));
  const jobRequests: string[] = [];
  page.on('request', (r) => new URL(r.url()).pathname.startsWith('/api/jobs/') && jobRequests.push(r.url()));
  for (const path of ['/studio']) {
    await page.goto(path);
    const offline = page.getByTestId('stand-offline');
    await expect(offline).toBeVisible();
    await expect(offline).toContainText('Live stand is offline');
    await expect(offline.getByRole('link')).toHaveAttribute('href', '/recording');
    await expect(page.getByTestId('stand-offline')).toHaveCount(1);
    await expect(page.getByTestId('scene-picker')).toHaveCount(0);
  }
  await expect(page.locator('button[data-testid^="scene-"]')).toHaveCount(0);
  await expect(page.getByTestId('upload-blend')).toHaveCount(0);
  // history in localStorage: with /api unavailable, job statuses are not requested on /renders
  await page.goto('/renders');
  await expect(page.getByTestId('renders-list').getByRole('link', { name: 'old-job' })).toBeVisible();
  expect(jobRequests).toEqual([]);
});

test('/addon: add-on file served with code 200; /recording makes no requests to /api or /ws', async ({ page, request }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording');
  await page.goto('/addon');
  const href = await page.getByTestId('addon-link').getAttribute('href');
  const res = await request.get(href!);
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain('bl_info');

  const hits: string[] = [];
  page.on('request', (r) => /\/(api|ws)\//.test(new URL(r.url()).pathname) && hits.push(r.url()));
  page.on('websocket', (ws) => hits.push(ws.url()));
  await page.goto('/recording?speed=20');
  await expect(page.getByTestId('mode-badge')).toHaveText('Recording');
  await expect(page.getByTestId('frame-0')).toBeVisible({ timeout: 30_000 });
  expect(hits).toEqual([]);
});

test('Studio: scene and "Render over Fiber" create a job, URL is the render screen, job listed in Renders', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'no synthetic recording');
  await fakeCoordinator(page);
  await page.goto('/studio');
  await page.locator('button[data-testid^="scene-"]').first().click();
  await page.getByTestId('render-start').click();
  await expect(page).toHaveURL(new RegExp(`/studio/${FAKE_JOB}$`));
  await waitJobDone(page);
  await page.getByTestId('app-nav').getByRole('link', { name: 'Renders' }).click();
  await expect(page.getByTestId('renders-list').getByRole('link', { name: FAKE_JOB })).toHaveAttribute('href', `/studio/${FAKE_JOB}`);
});

test('/api/network answers 200 text/html (site copy without backend): stand-offline on /studio', async ({ page }) => {
  await page.route('**/api/network', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html></html>' }));
  await page.goto('/studio');
  await expect(page.getByTestId('stand-offline')).toBeVisible();
});
