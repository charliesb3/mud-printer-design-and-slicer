import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 180000,
  workers: 2,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:5177', viewport: { width: 1600, height: 1000 }, acceptDownloads: true },
  webServer: { command: 'npx vite --port 5177 --strictPort', url: 'http://localhost:5177', reuseExistingServer: true, timeout: 60000 },
});
