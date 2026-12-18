import { defineConfig } from '@playwright/test';

// One e2e/ac-<n>.spec.ts file per scenario in docs/spec/ACCEPTANCE.md.
// E2E_BASE_URL is a live stand (https://…); without it the built web app starts (vite preview) and scenarios run
// in Replay mode or against a fake coordinator (e2e/fake-coordinator.ts).
const stand = process.env.E2E_BASE_URL;
// Each worktree gets its own port: parallel worker scripts/verify runs do not share a server.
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
