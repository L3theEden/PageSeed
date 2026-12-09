import { defineConfig } from '@playwright/test';

const port = process.env.PAGESEED_TEST_PORT ?? '4180';
const baseURL = `http://127.0.0.1:${port}`;
const outputDir = process.env.PAGESEED_TEST_OUTPUT ?? 'output/playwright/test-results';

export default defineConfig({
  testDir: './tests',
  outputDir,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: `${outputDir}-report.json` }]],
  use: {
    browserName: 'chromium',
    baseURL,
    timezoneId: 'Asia/Shanghai',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node demo/server.ts',
    env: { PAGESEED_DEMO_PORT: port },
    url: `${baseURL}/health`,
    reuseExistingServer: false,
  },
});
