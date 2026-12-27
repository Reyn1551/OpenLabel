import { expect, test } from '@playwright/test';

async function loadDemo(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Load demo dataset' }).first().click();
  await expect(page.getByRole('application', { name: /Annotation canvas/i })).toBeVisible({ timeout: 20_000 });
}

test('route-pair shortcuts keep working after thumbnails, dialogs, search, and uppercase keys', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await loadDemo(page);

  const rail = page.locator('ul[aria-label="Images"]');
  const current = rail.locator('button[aria-current="true"]');
  const initialName = (await current.innerText()).trim();

  // Click a middle thumbnail, then press D and A
  await rail.locator('> li > button').nth(5).click();
  const afterClick = (await current.textContent()) ?? '';
  await page.keyboard.press('D'); // uppercase / Caps Lock
  await expect(current).not.toHaveText(afterClick);
  await page.keyboard.press('a');
  await expect(current).toHaveText(afterClick);

  // Focus search input, type, Escape clears & second Escape blurs back to canvas shortcuts
  const search = page.getByLabel('Search by name or tag');
  await search.click();
  await search.fill('nonexistent_xyz');
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await page.keyboard.press('Escape');
  await page.keyboard.press('d');
  await expect(current).not.toHaveText(afterClick);

  // Open shortcuts modal: A/D must NOT change image behind modal
  const beforeDialog = (await current.textContent()) ?? '';
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('d');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(current).toHaveText(beforeDialog);

  // After closing modal, D works immediately again
  await page.keyboard.press('d');
  await expect(current).not.toHaveText(beforeDialog);

  // Delete currently selected image via Inspector Image tab -> selects next image, never blank
  await page.locator('aside').getByRole('tab', { name: 'Images' }).click();
  await page.locator('aside').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('application', { name: /Annotation canvas/i })).toBeVisible();
  await expect(rail.locator('> li > button')).toHaveCount(15);

  void initialName;
  expect(errors).toEqual([]);
});

test('cross-page integrations: Health -> Studio filter, Deploy -> Auto Label, Versions presets, Join guard', async ({ page }) => {
  await loadDemo(page);
  const projectUrl = new URL(page.url());
  const projectBase = projectUrl.pathname.replace(/\/annotate$/, '');

  // Deploy empty state links directly to Studio Auto Label tab
  await page.getByRole('link', { name: 'Run your model' }).click();
  await page.getByRole('link', { name: 'Train in Studio' }).click();
  await expect(page).toHaveURL(/tab=autolabel/);
  await expect(page.locator('aside').getByRole('tab', { name: 'Auto Label' })).toHaveAttribute('aria-selected', 'true');

  // Health page unannotated CTA jumps to unlabeled filter in Studio
  await page.getByRole('link', { name: 'Dataset health' }).click();
  await page.getByRole('link', { name: /Review unlabeled images/i }).first().click();
  await expect(page).toHaveURL(/filter=unlabeled/);
  await expect(page.locator('ul[aria-label="Images"] > li > button')).toHaveCount(9);

  // Invalid query params recover gracefully
  await page.goto(`${projectBase}/annotate?image=does-not-exist&filter=bogus&tab=invalid`);
  await expect(page.getByRole('application', { name: /Annotation canvas/i })).toBeVisible();

  // Versions validation & presets
  await page.getByRole('link', { name: 'Dataset versions' }).click();
  await page.getByRole('button', { name: 'New version' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('train split percent').fill('50');
  await expect(dialog.getByRole('alert')).toContainText('100');
  await dialog.getByRole('button', { name: '80/10/10' }).click();
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Create' }).click();
  const exportDialog = page.getByRole('dialog', { name: /Export dataset/i });
  await expect(exportDialog).toBeVisible();
  await expect(exportDialog).toContainText('yolo26n.pt');
  const formatPicker = exportDialog.getByRole('combobox', { name: 'Format' });
  await formatPicker.click();
  await page.getByRole('option', { name: 'RF-DETR / Split COCO JSON' }).click();
  await expect(exportDialog).toContainText('RFDETRBase');
  await formatPicker.click();
  await page.getByRole('option', { name: 'Hugging Face ImageFolder (metadata.jsonl)' }).click();
  await expect(exportDialog).toContainText('load_dataset("imagefolder"');

  // Malformed Join URL shows bad-link error and creates no junk project
  await page.goto('/join?p=../../../evil&room=x');
  await expect(page.getByRole('alert')).toContainText(/incomplete/i);
});

test('workspace backup export and restore round-trip', async ({ page }) => {
  await loadDemo(page);
  await page.getByRole('button', { name: 'Settings' }).click();

  // Trigger workspace export and capture downloaded file
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export all projects' }).click(),
  ]);
  const backupPath = await download.path();
  expect(backupPath).toBeTruthy();

  // Delete all local data
  await page.getByRole('button', { name: 'Delete all local data' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  // Confirm Dashboard is empty
  await page.getByRole('link', { name: 'OpenLabel' }).click();
  await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible();

  // Restore from downloaded backup
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('input[type="file"][aria-label="Restore backup"]').setInputFiles(backupPath!);
  await expect(page.getByText(/Restored 1 projects, 16 images/i).first()).toBeVisible({ timeout: 15_000 });

  // Verify restored project appears on Dashboard and opens with canvas image
  await page.getByRole('link', { name: 'OpenLabel' }).click();
  await expect(page.getByRole('heading', { name: /Demo: industrial parts/i })).toBeVisible();
  await page.getByRole('link', { name: /Open project/i }).first().click();
  await expect(page.getByRole('application', { name: /Annotation canvas/i })).toBeVisible({ timeout: 15_000 });
});
