import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  expect: {
    timeout: 5000,
  },
  fullyParallel: false,
  retries: 0,
  workers: 1,
  use: {
    baseURL: 'http://localhost:3020',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: '/home/farid/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome',
    },
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
      },
    },
  ],
  webServer: [
    {
      command:
        'DATABASE_URL="postgresql://postgres:postgrespassword@localhost:5439/fuse_control_db?schema=public" PORT=3010 node ../api/dist/main.js',
      url: 'http://localhost:3010/api/health',
      reuseExistingServer: true,
      timeout: 15000,
    },
    {
      command: 'PORT=3020 INTERNAL_API_URL="http://localhost:3010" pnpm exec next start -p 3020',
      url: 'http://localhost:3020/sign-in',
      reuseExistingServer: true,
      timeout: 15000,
    },
  ],
});
