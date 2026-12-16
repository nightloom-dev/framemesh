// AC-33: структура сайта (SPEC §9.1, ADR-0021) — на собранной Studio (vite preview) и подменном coordinator.
import { test, expect, type Page } from '@playwright/test';
import { FAKE_JOB, HAS_RECORDING, fakeCoordinator, waitJobDone } from './fake-coordinator.ts';

const errorsOf = (page: Page) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
};

test('/: кнопка в приложение, запись и guide; меню приложения без перезагрузки страницы', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи');
  await fakeCoordinator(page);
  const errors = errorsOf(page);
  await page.goto('/');
  await expect(page.getByTestId('page-landing')).toBeVisible();
  await expect(page.getByTestId('watch-replay')).toHaveAttribute('href', '/app/replay');
  await expect(page.getByRole('link', { name: "Judges' 2-Minute Test" })).toHaveAttribute('href', '/guide');
  await page.getByTestId('launch-app').click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByTestId('page-overview')).toBeVisible();

  // один и тот же элемент значка: страница не перезагружалась
  await page.getByTestId('mode-badge').evaluate((el) => ((el as unknown as { __same: boolean }).__same = true));
  const menu = page.getByTestId('app-nav');
  for (const [label, path, testid] of [
    ['New render', '/app/new', 'page-new-render'],
    ['Renders', '/app/renders', 'page-renders'],
    ['Network', '/app/network', 'page-network'],
    ['Blender add-on', '/app/addon', 'page-addon'],
    ['Overview', '/app', 'page-overview'],
  ] as const) {
    await menu.getByRole('link', { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByTestId(testid)).toBeVisible();
    await expect(menu.getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page');
    expect(await page.getByTestId('mode-badge').evaluate((el) => (el as unknown as { __same?: boolean }).__same), `${path}: значок режима — тот же элемент`).toBe(true);
  }
  // назад по истории тоже без перезагрузки
  await page.goBack();
  await expect(page.getByTestId('page-addon')).toBeVisible();
  expect(await page.getByTestId('mode-badge').evaluate((el) => (el as unknown as { __same?: boolean }).__same)).toBe(true);
  expect(errors).toEqual([]);
});

test('старые ссылки заменяются, неизвестный путь — Not found', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи');
  await fakeCoordinator(page);
  await page.goto('/?mode=replay&speed=20');
  await expect(page).toHaveURL(/\/app\/replay\?speed=20$/);
  await expect(page.getByTestId('mode-badge')).toHaveText('Replay');

  await page.goto(`/?job=${FAKE_JOB}`);
  await expect(page).toHaveURL(new RegExp(`/app/renders/${FAKE_JOB}$`));
  await expect(page.getByTestId('page-job')).toBeVisible();

  await page.goto('/?job=..%2Fx');
  await expect(page).toHaveURL(/\/app\/renders$/);

  await page.goto('/no/such/page');
  await expect(page.getByTestId('page-not-found')).toBeVisible();
  await page.getByTestId('page-not-found').getByRole('link', { name: 'Open the app' }).click();
  await expect(page.getByTestId('page-overview')).toBeVisible();
});

test('/api недоступен: на /app и /app/new одно состояние «стенд недоступен» со ссылкой на запись', async ({ page }) => {
  await page.route('**/api/**', (r) => r.abort());
  await page.addInitScript(() => localStorage.setItem('framemesh.renders', JSON.stringify([{ job_id: 'old-job', scene: 'upload', created_at: '2026-12-16T10:42:30Z' }])));
  const jobRequests: string[] = [];
  page.on('request', (r) => new URL(r.url()).pathname.startsWith('/api/jobs/') && jobRequests.push(r.url()));
  for (const path of ['/app', '/app/new']) {
    await page.goto(path);
    const offline = page.getByTestId('stand-offline');
    await expect(offline).toBeVisible();
    await expect(offline).toContainText('Live stand is offline');
    await expect(offline.getByRole('link')).toHaveAttribute('href', '/app/replay');
    await expect(page.getByTestId('stand-offline')).toHaveCount(1);
    await expect(page.getByTestId('scene-picker')).toHaveCount(0);
  }
  await expect(page.locator('button[data-testid^="scene-"]')).toHaveCount(0);
  await expect(page.getByTestId('upload-blend')).toHaveCount(0);
  // история в localStorage: при недоступном /api статусы джобов не запрашиваются ни на /app, ни на /app/renders
  await page.goto('/app/renders');
  await expect(page.getByTestId('renders-list').getByRole('link', { name: 'old-job' })).toBeVisible();
  await page.goto('/app');
  await expect(page.getByTestId('recent-renders')).toContainText('old-job');
  expect(jobRequests).toEqual([]);
});

test('/app/addon: файл add-on отдаётся с кодом 200; на /app/replay запросов к /api и /ws нет', async ({ page, request }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи');
  await page.goto('/app/addon');
  const href = await page.getByTestId('addon-link').getAttribute('href');
  const res = await request.get(href!);
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain('bl_info');

  const hits: string[] = [];
  page.on('request', (r) => /\/(api|ws)\//.test(new URL(r.url()).pathname) && hits.push(r.url()));
  page.on('websocket', (ws) => hits.push(ws.url()));
  await page.goto('/app/replay?speed=20');
  await expect(page.getByTestId('mode-badge')).toHaveText('Replay');
  await expect(page.getByTestId('frame-0')).toBeVisible({ timeout: 30_000 });
  expect(hits).toEqual([]);
});

test('New render: сцена создаёт джоб, адрес — страница джоба, джоб в списке Renders', async ({ page }) => {
  test.fixme(!HAS_RECORDING, 'нет синтетической записи');
  await fakeCoordinator(page);
  await page.goto('/app/new');
  await page.locator('button[data-testid^="scene-"]').first().click();
  await expect(page).toHaveURL(new RegExp(`/app/renders/${FAKE_JOB}$`));
  await waitJobDone(page);
  await page.getByTestId('app-nav').getByRole('link', { name: 'Renders' }).click();
  await expect(page.getByTestId('renders-list').getByRole('link', { name: FAKE_JOB })).toHaveAttribute('href', `/app/renders/${FAKE_JOB}`);
});

test('/api/network отвечает 200 text/html (копия сайта без backend): stand-offline на /app', async ({ page }) => {
  await page.route('**/api/network', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html></html>' }));
  await page.goto('/app');
  await expect(page.getByTestId('stand-offline')).toBeVisible();
});
