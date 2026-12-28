import { expect, test } from '@playwright/test';
import path from 'path';
import { FIXTURES, ask, expectNoSeriousA11yViolations, lastAnswer, registerViaApi, signIn, uploadViaApi } from './helpers';

test('workspace with documents and an answer has no serious axe violations', async ({ page, request }) => {
  const account = await registerViaApi(request);
  await uploadViaApi(request, account, 'error-codes.txt');
  await signIn(page, account);
  await expectNoSeriousA11yViolations(page);

  await ask(page, 'Which ticket queue handles ERR-9100?');
  const answer = lastAnswer(page);
  await expect(answer.locator('[data-status="done"]')).toBeVisible();
  await answer.getByText(/\d+ sources?/).click();
  await answer.getByRole('button', { name: 'Show retrieval scores' }).click();
  await expectNoSeriousA11yViolations(page);
});

test('keyboard-only: skip link, upload, ask and read the answer', async ({ page, request }) => {
  await signIn(page, await registerViaApi(request));

  // First Tab reveals the skip link, which jumps to the question box.
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to question box' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();

  // The upload control is a real button reachable by keyboard and opens the file chooser.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Upload files' })).toBeFocused();
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (await chooser).setFiles(path.join(FIXTURES, 'error-codes.txt'));
  await expect(page.getByTestId('document').filter({ hasText: 'error-codes.txt' })).toHaveAttribute('data-status', 'ready', {
    timeout: 20_000,
  });

  await skip.focus();
  await page.keyboard.press('Enter'); // activating the skip link moves focus to the question box
  const composer = page.getByRole('textbox', { name: 'Question' });
  await expect(composer).toBeFocused();
  await page.keyboard.type('What does ERR-5003 mean?');
  await page.keyboard.press('Enter');
  await expect(lastAnswer(page).locator('[data-status="done"]')).toBeVisible();
  await expect(composer).toBeFocused(); // focus stays in the composer for the next question

  await page.keyboard.press('PageUp');
  await expect(page.locator('article:focus')).toHaveAccessibleName('DocuMind answered');
});

test('progress and status are exposed to assistive technology', async ({ page, request }) => {
  await signIn(page, await registerViaApi(request));
  await expect(page.getByRole('progressbar', { name: /LLM budget/ })).toHaveAttribute('aria-valuenow', /\d+/);
  await expect(page.getByRole('status').first()).toBeAttached();
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Documents and account' })).toBeVisible();
});
