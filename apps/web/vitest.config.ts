import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@storage/game-core': decodeURIComponent(
        new URL('../../packages/game-core/src/index.ts', import.meta.url).pathname,
      ).replace(/^\/(\w:)/, '$1'),
    },
  },
  test: { include: ['src/**/__tests__/*.test.ts'] },
});
