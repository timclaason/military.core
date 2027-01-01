/**
 * Browser tests of the web app against a real API server: `npm run test:browser`. Each project starts its own
 * server on a new embedded database, and the Vite dev server in front of it.
 */
import { defineConfig, devices } from '@playwright/test';

const servers = (name: string, api: number, web: number, terms = '') => [
  {
    name: `${name} API`,
    command: `node --conditions=@military/source e2e/serve.ts ${api} ${terms}`,
    url: `http://127.0.0.1:${api}/healthz`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
  {
    name: `${name} web`,
    // Two dev servers for one project: each gets its own dependency cache.
    command: `npx vite --port ${web} --strictPort --bypass-lock --force`,
    url: `http://127.0.0.1:${web}`,
    env: { API_URL: `http://127.0.0.1:${api}`, VITE_CACHE_DIR: `node_modules/.vite-e2e-${name.toLowerCase()}` },
    reuseExistingServer: false,
    timeout: 120_000,
  },
];

export default defineConfig({
  testDir: 'e2e',
  // The tests share each project's database, so they run one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  projects: [
    { name: 'military', testMatch: 'military.spec.ts', use: { baseURL: 'http://127.0.0.1:5210' } },
    { name: 'civil', testMatch: 'civil.spec.ts', use: { baseURL: 'http://127.0.0.1:5211' } },
  ],
  webServer: [...servers('Military', 3210, 5210), ...servers('Civil', 3211, 5211, 'civil')],
});
