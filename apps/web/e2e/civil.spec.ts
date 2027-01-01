/** The web app on a server with a non-military vocabulary: civilian levels, workspace kinds and ISO times. */
import { type Page, expect, test } from '@playwright/test';

const ADMIN = 'Administrator (OFFICIAL-SENSITIVE)';

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('Signed in as').selectOption({ label: ADMIN });
  await expect(page.getByRole('heading', { name: 'Plans', exact: true })).toBeVisible();
}

const banner = (page: Page) => page.getByRole('note', { name: 'Highest marking on this page' }).first();

test("the banner and marking picker use the server's levels", async ({ page }) => {
  await signIn(page);
  await expect(banner(page)).toHaveText('OFFICIAL');
  await expect(banner(page)).toHaveCSS('background-color', 'rgb(29, 112, 184)');
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Browse', exact: true }).click();
  await page.getByRole('button', { name: 'New item' }).click();
  await expect(page.getByLabel('Classification level').locator('option')).toHaveText(['OFFICIAL', 'OFFICIAL-SENSITIVE']);

  await page.getByLabel('Title').fill('Sandbag stock');
  await page.getByLabel('Classification level').selectOption('OFFICIAL-SENSITIVE');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sandbag stock' })).toBeVisible();
  await expect(banner(page)).toHaveText('OFFICIAL-SENSITIVE');
  await expect(banner(page)).toHaveCSS('background-color', 'rgb(212, 53, 28)');
});

test("administration offers the server's workspace kinds and levels", async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Administration' }).click();
  await page.getByRole('navigation', { name: 'Administration' }).getByRole('button', { name: 'Workspaces' }).click();
  // The list shows each workspace's kind by its label in the vocabulary.
  await expect(page.getByRole('button', { name: 'First agency Agency · 1 member' })).toBeVisible();
  await page.getByRole('button', { name: 'New workspace', exact: true }).click();
  await expect(page.getByLabel('Kind').locator('option')).toHaveText(['Agency', 'Incident']);
  await page.getByLabel('Name').fill('River flood');
  await page.getByLabel('Kind').selectOption({ label: 'Incident' });
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'River flood' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'River flood Incident · 1 member' })).toBeVisible();
});

test('plans follow its processes and show times in ISO 8601', async ({ page }) => {
  await signIn(page);
  // Created through the API, since the new plan form does not ask for an H-hour.
  const headers = { 'x-dev-user': 'admin', 'x-military-csrf': '1' };
  const [workspace] = await (await page.request.get('/api/v1/workspaces', { headers })).json();
  const created = await page.request.post('/api/v1/objects', {
    headers,
    data: { workspaceId: workspace.id, type: 'plan', title: 'Flood response', data: { kind: 'Other', hHour: '2027-03-12T06:00:00Z' }, marking: { level: 'OFFICIAL' } },
  });
  expect(created.status()).toBe(201);
  await page.reload();
  await page.getByRole('button', { name: /Flood response/ }).click();
  await expect(page.getByText('Military decision-making process (MDMP) · H-hour 2027-03-12 06:00Z')).toBeVisible();
});
