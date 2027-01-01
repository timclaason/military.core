/** The web app on the seeded exercise, in the military vocabulary. */
import { type Page, expect, test } from '@playwright/test';

const PLANNER = 'Lead planner (SECRET//NOFORN)';
const LOGISTICS = 'Logistics officer (CUI)';
const OBSERVER = 'Observer (UNCLASSIFIED)';

async function signIn(page: Page, name: string) {
  await page.goto('/');
  await page.getByLabel('Signed in as').selectOption({ label: name });
  await expect(page.getByRole('heading', { name: 'Plans', exact: true })).toBeVisible();
}

const banner = (page: Page) => page.getByRole('note', { name: 'Highest marking on this page' }).first();
const items = (page: Page) => page.getByRole('navigation', { name: 'Plan items' });

async function browse(page: Page) {
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Browse', exact: true }).click();
  await expect(items(page).getByText('OBJ OAK', { exact: true })).toBeVisible();
}

test('people see only the items their clearance allows, and the banner shows the highest marking', async ({ page }) => {
  await signIn(page, PLANNER);
  await browse(page);
  await expect(items(page).getByText('PIR 1: Is the far bank occupied?')).toBeVisible();
  await expect(items(page).getByText('Bulk fuel')).toBeVisible();
  await expect(banner(page)).toHaveText('SECRET//NOFORN');
  // Colours come from the vocabulary's levels.
  await expect(banner(page)).toHaveCSS('background-color', 'rgb(200, 16, 46)');

  await signIn(page, OBSERVER);
  await browse(page);
  await expect(items(page).getByText('PIR 1: Is the far bank occupied?')).toHaveCount(0);
  await expect(items(page).getByText('Bulk fuel')).toHaveCount(0);
  await expect(banner(page)).toHaveText('UNCLASSIFIED');
  await expect(banner(page)).toHaveCSS('background-color', 'rgb(0, 122, 51)');
});

test('a plan shows its process, its steps and its H-hour', async ({ page }) => {
  await signIn(page, OBSERVER);
  await page.getByRole('button', { name: /OPLAN 27-01 Granite Ford/ }).click();
  await expect(page.getByText('Military decision-making process (MDMP) · H-hour 120200ZMAR27')).toBeVisible();
  const steps = page.getByRole('navigation', { name: 'Planning steps' }).getByRole('button');
  await expect(steps).toHaveCount(7);
  await expect(page.getByRole('heading', { name: '5. COA comparison' })).toBeVisible();
  // An observer can read the plan but not change it.
  await expect(page.getByRole('button', { name: 'Mark step done' })).toHaveCount(0);
});

test('the marking picker offers only levels up to your own', async ({ page }) => {
  await signIn(page, LOGISTICS);
  await browse(page);
  await page.getByRole('button', { name: 'New item' }).click();
  const level = page.getByLabel('Classification level');
  await expect(level.locator('option')).toHaveText(['UNCLASSIFIED', 'CUI']);
});

test('a new item is saved and listed', async ({ page }) => {
  await signIn(page, PLANNER);
  await browse(page);
  await page.getByRole('button', { name: 'New item' }).click();
  await page.getByLabel('Type').selectOption({ label: 'Task' });
  await page.getByLabel('Title').fill('Reconnoitre the ford');
  await page.getByLabel('Classification level').selectOption('CUI');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Reconnoitre the ford' })).toBeVisible();
  await page.reload();
  await expect(items(page).getByText('Reconnoitre the ford')).toBeVisible();
});

test('two people edit a document together', async ({ browser }) => {
  // Separate contexts, so each keeps its own sign-in.
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const [planner, logistics] = await Promise.all(contexts.map((c) => c.newPage()));
  const open = async (page: Page, name: string) => {
    await signIn(page, name);
    await browse(page);
    await items(page).getByText('OPORD 27-01 (draft)').click();
    await expect(page.locator('.ProseMirror')).toContainText('Operation order');
  };
  await Promise.all([open(planner!, PLANNER), open(logistics!, LOGISTICS)]);

  const line = `Radio check at ${Date.now()}`;
  await planner!.locator('.ProseMirror').getByText('References:').click();
  await planner!.keyboard.press('End');
  await planner!.keyboard.type(` ${line}`);
  await expect(logistics!.locator('.ProseMirror')).toContainText(line);
  await expect(planner!.getByText('Saved', { exact: true })).toBeVisible({ timeout: 15_000 });

  // It was stored, not only passed between the two browsers.
  await logistics!.reload();
  await expect(logistics!.locator('.ProseMirror')).toContainText(line);
  await Promise.all(contexts.map((c) => c.close()));
});
