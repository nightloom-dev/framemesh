import { defineConfig } from 'vitest/config';

// Workspace unit tests (ADR-0003): next to the code or in the package's test/. e2e/ runs under Playwright;
// worker worktrees (.claude/, .longhaul/tmp/) run their own.
export default defineConfig({
  test: {
    include: [
      '{packages,apps}/*/{src,test}/**/*.test.{ts,tsx}',
      'scripts/**/*.test.ts',
    ],
    // Headroom for a loaded machine (several agents run verify at once): with the 5 s default, tests that
    // decode frames or spawn child processes timed out without a defect. Per-test timeouts still apply.
    testTimeout: 20_000,
  },
});
