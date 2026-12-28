import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests. They expect the API (MOCK_LLM=true, MOCK_STREAM_DELAY_MS=40)
 * and its worker to be running on API_URL, and build/serve the web app with the
 * E2E hooks enabled (see the `web-e2e` CI job).
 */
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:3000';

export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Use a preinstalled Chromium when provided (e.g. sandboxes without browser downloads).
        launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
      },
    },
  ],
  webServer: process.env.SKIP_WEB_SERVER
    ? undefined
    : {
        command: 'npm run start',
        url: WEB_URL,
        reuseExistingServer: true,
        timeout: 60_000,
      },
});
