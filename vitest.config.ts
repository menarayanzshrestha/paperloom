import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/core/types.ts', 'src/browser/**'], reporter: ['text', 'json-summary'], thresholds: { statements: 90, lines: 90, functions: 90, branches: 85 } },
  },
});
