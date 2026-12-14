import { defineConfig } from 'vitest/config';

// Unit-тесты workspace (ADR-0003): рядом с кодом или в test/ пакета. e2e/ гоняет Playwright,
// worktree воркеров (.claude/, .longhaul/tmp/) — свои.
export default defineConfig({
  test: {
    include: [
      '{packages,apps}/*/{src,test}/**/*.test.{ts,tsx}',
      'scripts/**/*.test.ts',
    ],
    // Запас под загруженную машину (несколько агентов гоняют verify разом): при 5 с по умолчанию тесты с
    // декодированием кадров и дочерними процессами краснели по таймауту без дефекта. Свои сроки у тестов остаются.
    testTimeout: 20_000,
  },
});
