import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: 'tests/support/global-setup.ts',
    // The files share one Postgres database and one Redis database, so they run one at a time.
    fileParallelism: false,
    testTimeout: 15_000,
  },
});
