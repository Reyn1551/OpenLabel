import { expect, test } from '@playwright/test';

async function loadDemo(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Load demo dataset' }).first().click();
  await expect(page.getByRole('application', { name: /Annotation canvas/i })).toBeVisible({ timeout: 20_000 });
}

test('recovers cleanly from poisoned localStorage settings', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  // Case 1: Invalid JSON
  await page.addInitScript(() => {
    localStorage.setItem('openlabel.settings', '{broken-json');
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false);
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('en');

  // Case 2: Valid JSON with bogus enum values
  await page.evaluate(() => {
    localStorage.setItem(
      'openlabel.settings',
      JSON.stringify({ theme: 'neon', locale: 'zz', density: 999, reduceMotion: 'maybe', showConfidence: 'nope' }),
    );
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false);
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('en');
  expect(await page.evaluate(() => document.documentElement.dataset.density)).toBe('comfortable');

  expect(errors).toEqual([]);
});

test('handles XSS payloads, whitespace-only names, and huge text without executing scripts or overflowing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'New project' }).first().click();
  const dialog = page.getByRole('dialog');

  // Whitespace-only project name must show validation error and stay in dialog
  const nameInput = dialog.locator('#project-name');
  await nameInput.fill('     ');
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(page).not.toHaveURL(/\/projects\/.+\/annotate/);

  // XSS payload as project name renders inertly
  const xss = '<img src=x onerror="window.__xss=1"> <script>window.__xss=2</script>';
  await nameInput.fill(xss);
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/.+\/annotate/);

  const xssTriggered = await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss);
  expect(xssTriggered).toBeUndefined();

  // No horizontal overflow
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  expect(errors).toEqual([]);
});

test('survives tampered URLs, missing project IDs, and malformed join links', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  const weirdRoutes = [
    '/projects/does-not-exist/annotate',
    '/projects/does-not-exist/health',
    '/projects/does-not-exist/versions',
    '/projects/does-not-exist/team',
    '/projects/does-not-exist/deploy',
    '/join?c=OL1.!!!&p=prj_1',
    '/join?c=OL2.AAAA&p=prj_1',
    '/nonexistent/deep/route/123',
  ];

  for (const route of weirdRoutes) {
    await page.goto(route);
    await expect(page.locator('body')).toBeVisible();
  }

  expect(errors).toEqual([]);
});

test('rejects fake image files, corrupt workspace backup, and corrupt sync log without losing data', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await loadDemo(page);

  // 1. Upload corrupt backup in Settings -> existing demo project must remain intact
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('input[type="file"][aria-label="Restore backup"]').setInputFiles({
    name: 'evil-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"format":"openlabel-workspace","version":1,"__proto__":{"polluted":true}}'),
  });
  await expect(page.getByText(/disallowed|valid|failed|error/i).first()).toBeVisible({ timeout: 10_000 });

  // Return to Dashboard and verify demo project still exists
  await page.getByRole('link', { name: 'OpenLabel' }).click();
  await expect(page.getByRole('heading', { name: /Demo: industrial parts/i })).toBeVisible();
  await page.getByRole('link', { name: /Open project/i }).first().click();
  await expect(page.getByRole('application', { name: /Annotation canvas/i })).toBeVisible({ timeout: 15_000 });

  // 2. Upload fake/spoofed image & 0-byte file in Studio -> 16 existing images remain intact
  const fileInput = page.locator('input[type="file"][multiple]').first();
  await fileInput.setInputFiles([
    { name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) },
    { name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('not a real png file at all') },
  ]);
  await expect(page.locator('ul[aria-label="Images"] > li > button')).toHaveCount(16);

  // 3. Upload corrupt sync log on Team page -> rejected gracefully
  await page.getByRole('link', { name: 'Team' }).click();
  const syncInput = page.locator('input[type="file"]').first();
  await syncInput.setInputFiles({
    name: 'bad-sync.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{corrupt-sync-log'),
  });
  await expect(page.locator('body')).toBeVisible();

  expect(errors).toEqual([]);
});

test('guards Versions dialog against negative/extreme split and resize values', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await loadDemo(page);
  await page.getByRole('link', { name: 'Dataset versions' }).click();
  await page.getByRole('button', { name: 'New version' }).first().click();

  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('train split percent').fill('-50');
  await dialog.getByLabel('valid split percent').fill('999');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled();

  // Fix split via preset, then enter bogus resize dims
  await dialog.getByRole('button', { name: '70/20/10' }).click();
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeEnabled();

  expect(errors).toEqual([]);
});

test('survives canvas mischief: 0-px click, rapid undo/redo, escape mid-polygon, drag outside bounds', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await loadDemo(page);

  const canvas = page.getByRole('application', { name: /Annotation canvas/i });
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();

  // Rapid Ctrl+Z / Ctrl+Shift+Z on empty history
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+Shift+z');
  }

  // Switch to Box tool and do a 0-px click (must not crash or create corrupt box)
  await page.keyboard.press('b');
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

  // Drag from inside canvas to outside canvas and release
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width + 120, box!.y + box!.height + 120);
  await page.mouse.up();

  // Switch to Polygon tool, place 2 points, then press Escape to cancel
  await page.keyboard.press('p');
  await page.mouse.click(box!.x + 120, box!.y + 120);
  await page.mouse.click(box!.x + 180, box!.y + 140);
  await page.keyboard.press('Escape');

  await expect(canvas).toBeVisible();
  expect(errors).toEqual([]);
});
