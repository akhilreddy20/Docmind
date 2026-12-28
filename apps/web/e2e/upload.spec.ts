import { expect, test } from '@playwright/test';
import path from 'path';
import { FIXTURES, registerViaApi, signIn } from './helpers';

test.beforeEach(async ({ page, request }) => {
  await signIn(page, await registerViaApi(request));
});

test('upload appears optimistically with progress, then becomes ready', async ({ page }) => {
  // Hold the upload request so the optimistic state is observable.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/documents', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await held;
    await route.continue();
  });

  await page.locator('#file-input').setInputFiles(path.join(FIXTURES, 'error-codes.txt'));

  const pending = page.getByTestId('pending-upload');
  await expect(pending).toHaveCount(1);
  await expect(pending).toContainText('error-codes.txt');
  await expect(pending.getByRole('progressbar', { name: 'Uploading error-codes.txt' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Uploading 1 file/ })).toBeVisible();

  release();
  await expect(pending).toHaveCount(0);
  const doc = page.getByTestId('document').filter({ hasText: 'error-codes.txt' });
  await expect(doc).toHaveAttribute('data-status', 'ready', { timeout: 20_000 });
  await expect(page.getByTestId('docs-status')).toContainText('error-codes.txt is ready');
});

test('unsupported files are rejected instantly without a request', async ({ page }) => {
  let posted = false;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/documents')) posted = true;
  });
  await page.locator('#file-input').setInputFiles(path.join(FIXTURES, 'unsupported.exe'));
  const row = page.getByTestId('pending-upload');
  await expect(row).toContainText('Unsupported file type ".exe"');
  await expect(row.getByRole('button', { name: /retry/ })).toHaveCount(0);
  await row.getByRole('button', { name: /dismiss/ }).click();
  await expect(row).toHaveCount(0);
  expect(posted).toBe(false);
});

test('failed upload can be retried', async ({ page }) => {
  let calls = 0;
  await page.route('**/documents', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    calls++;
    if (calls === 1) {
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Disk full' }) });
    }
    return route.continue();
  });

  await page.locator('#file-input').setInputFiles(path.join(FIXTURES, 'employee-handbook.md'));
  const row = page.getByTestId('pending-upload');
  await expect(row).toContainText('Disk full');
  await row.getByRole('button', { name: 'retry upload of employee-handbook.md' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId('document').filter({ hasText: 'employee-handbook.md' })).toHaveAttribute('data-status', 'ready', {
    timeout: 20_000,
  });
  expect(calls).toBe(2);
});

test('delete is optimistic and asks for confirmation', async ({ page }) => {
  await page.locator('#file-input').setInputFiles(path.join(FIXTURES, 'error-codes.txt'));
  const doc = page.getByTestId('document').filter({ hasText: 'error-codes.txt' });
  await expect(doc).toHaveAttribute('data-status', 'ready', { timeout: 20_000 });
  await doc.getByRole('button', { name: 'delete error-codes.txt' }).click();
  const confirm = doc.getByRole('button', { name: 'confirm delete error-codes.txt' });
  await expect(confirm).toBeFocused();
  await confirm.click();
  await expect(doc).toHaveCount(0);
});
