import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['scripts/live.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
