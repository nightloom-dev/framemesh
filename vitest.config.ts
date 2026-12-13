import { defineConfig } from 'vitest/config';

// Unit-тесты workspace (ADR-0003): рядом с кодом или в test/ пакета. e2e/ гоняет Playwright,
export default defineConfig({
  test: {
    include: [
      '{packages,apps}/*/{src,test}/**/*.test.{ts,tsx}',
      'scripts/**/*.test.ts',
    ],
  },
});
