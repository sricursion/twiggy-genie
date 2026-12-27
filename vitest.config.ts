import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') } },
  test: { testTimeout: 30_000, hookTimeout: 60_000, maxWorkers: 2 },
});
