import { defineConfig } from '@playwright/test';

// Один файл e2e/ac-<n>.spec.ts на сценарий из docs/spec/ACCEPTANCE.md.
// Когда появится приложение — раскомментируй webServer (команда запуска из M0).
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000' },
  // port, не url: Playwright не считает ответ 404 на / готовностью сервера.
  // webServer: { command: 'npm run start', port: 3000, reuseExistingServer: !process.env.CI },
});
