import { defineConfig } from '@playwright/test';

// Один файл e2e/ac-<n>.spec.ts на сценарий из docs/spec/ACCEPTANCE.md.
// E2E_BASE_URL — живой стенд (https://…); без него поднимается собранный web (vite preview), сценарии идут
// в режиме Replay или против подменённого coordinator (e2e/fake-coordinator.ts).
const stand = process.env.E2E_BASE_URL;
// Порт свой у каждой worktree: параллельные scripts/verify воркеров не делят сервер.
const port = 4200 + ([...process.cwd()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 700);

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: stand ?? `http://localhost:${port}` },
  webServer: stand
    ? undefined
    : {
        command: `npm run -s build -w @framemesh/web && npm run -s preview -w @framemesh/web -- --port ${port} --strictPort`,
        port,
        reuseExistingServer: false,
        timeout: 180_000,
      },
});
