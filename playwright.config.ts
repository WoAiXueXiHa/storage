import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60000,
  use: {
    baseURL: 'http://127.0.0.1:18469',
    viewport: { width: 1440, height: 900 },
    channel: process.env.CHROME_CHANNEL || undefined,
    trace: 'retain-on-failure',
  },
  webServer: {
    command:
      'npm run build && npm exec -w @storage/web -- vite preview --host 127.0.0.1 --port 18469 --strictPort',
    url: 'http://127.0.0.1:18469',
    timeout: 60000,
  },
});
