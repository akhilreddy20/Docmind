import { expect, test } from '@playwright/test';
import { registerViaApi, signIn } from './helpers';

test.beforeEach(async ({ page, request }) => {
  await signIn(page, await registerViaApi(request));
  await page.waitForFunction(() => (window as any).__documind?.seedMessages);
});

test('a 2,000-message history keeps only a small window in the DOM', async ({ page }) => {
  await page.evaluate(() => (window as any).__documind.seedMessages(1000));
  const feed = page.getByRole('feed', { name: 'Conversation' });
  const articles = feed.getByRole('article');
  await expect(articles.first()).toBeVisible();

  const rendered = await articles.count();
  expect(rendered).toBeGreaterThan(0);
  expect(rendered).toBeLessThan(60);
  await expect(articles.first()).toHaveAttribute('aria-setsize', '2000');

  // Starts pinned to the newest message.
  await expect(page.getByText('Seeded question #1000')).toBeVisible();

  // Scroll to the very top: the first message is rendered, the newest is not.
  await page.locator('.messages').evaluate((el) => (el.scrollTop = 0));
  await expect(page.getByText('Seeded question #1', { exact: true })).toBeVisible();
  await expect(page.getByText('Seeded question #1000')).toHaveCount(0);
  expect(await articles.count()).toBeLessThan(60);

  // "Jump to latest" brings the newest message back.
  await page.getByRole('button', { name: /Jump to latest/ }).click();
  await expect(page.getByText('Seeded question #1000')).toBeVisible();
});

test('keyboard: Page Up/Down moves between messages, Ctrl+End returns to the composer', async ({ page }) => {
  await page.evaluate(() => (window as any).__documind.seedMessages(200));
  const composer = page.getByRole('textbox', { name: 'Question' });
  await composer.focus();
  await page.keyboard.press('PageUp');
  const focused = page.locator('article:focus');
  await expect(focused).toHaveAttribute('aria-posinset', '400');

  await page.keyboard.press('PageUp');
  await expect(focused).toHaveAttribute('aria-posinset', '399');
  for (let i = 0; i < 30; i++) await page.keyboard.press('PageUp'); // walks past the overscan window
  await expect(focused).toHaveAttribute('aria-posinset', '369');

  await page.keyboard.press('PageDown');
  await expect(focused).toHaveAttribute('aria-posinset', '370');

  await page.keyboard.press('Control+End');
  await expect(composer).toBeFocused();
});
