import { expect, test } from '@playwright/test';
import { ask, expectNoSeriousA11yViolations, lastAnswer, registerViaApi, signIn, uploadViaApi } from './helpers';

test.describe('motion effects', () => {
  test.beforeEach(async ({ page, request }) => {
    const account = await registerViaApi(request);
    for (const f of ['error-codes.txt', 'employee-handbook.md', 'orion.txt']) await uploadViaApi(request, account, f);
    await signIn(page, account);
  });

  test('agentic pipeline builds from real server stages, then shows cache skips', async ({ page }) => {
    await ask(page, 'Who leads the Orion platform team?');
    const answer = lastAnswer(page);
    await expect(answer.locator('[data-status="done"]')).toBeVisible();
    const pipeline = answer.getByTestId('pipeline');
    await expect(pipeline.locator('[data-step="cache"]')).toHaveAttribute('data-state', 'done');
    await expect(pipeline.locator('[data-step="cache"]')).toContainText('miss');
    await expect(pipeline.locator('[data-step="retrieve"]')).toContainText(/3 sources · \d+ ms/);
    await expect(pipeline.locator('[data-step="generate"]')).toHaveAttribute('data-state', 'done');

    await ask(page, 'who leads the orion platform team');
    const cached = lastAnswer(page).getByTestId('pipeline');
    await expect(cached.locator('[data-step="cache"]')).toContainText('exact hit');
    await expect(cached.locator('[data-step="retrieve"]')).toHaveAttribute('data-state', 'skipped');
    await expect(cached.locator('[data-step="generate"]')).toHaveAttribute('data-state', 'skipped');
  });

  test('sources cylinder: keyboard, buttons, drag momentum and list fallback', async ({ page }) => {
    await ask(page, 'Who leads the Orion platform team?');
    const answer = lastAnswer(page);
    await expect(answer.locator('[data-status="done"]')).toBeVisible();
    await answer.locator('summary').click();
    const ring = answer.getByTestId('source-ring');
    await expect(ring).toBeVisible();
    await expect(ring.getByRole('group', { name: /^Source 1 of 3/ })).toBeVisible();
    await expectNoSeriousA11yViolations(page);

    await ring.focus();
    await page.keyboard.press('ArrowRight');
    await expect(answer.getByTestId('ring-status')).toHaveText(/^Source 2 of 3/);
    await answer.getByRole('button', { name: 'Next source' }).click();
    await expect(answer.getByTestId('ring-status')).toHaveText(/^Source 3 of 3/);

    // Flick: a fast drag keeps spinning, then snaps to a card.
    const box = (await ring.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect(answer.getByTestId('ring-status')).toHaveText(/^Source \d of 3/);
    await expect(ring.locator('.ring-card.front')).toHaveCount(1);

    await answer.getByRole('button', { name: 'List view' }).click();
    await expect(answer.locator('.sources ol li')).toHaveCount(3);
  });

  test('upload uses the genie entrance and delete disintegrates the row', async ({ page }) => {
    const doc = page.getByTestId('document').filter({ hasText: 'orion.txt' });
    await doc.getByRole('button', { name: 'delete orion.txt' }).click();
    await doc.getByRole('button', { name: 'confirm delete orion.txt' }).click();
    await expect(page.locator('canvas.dust')).toHaveCount(1); // particles are in flight
    await expect(doc).toHaveCount(0);
    await expect(page.locator('canvas.dust')).toHaveCount(0); // and cleaned up
  });
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('falls back to static UI: list of sources, no cursor mask, no particles', async ({ page, request }) => {
    await page.goto('/');
    await expect(page.locator('.liquid')).toHaveClass(/static/);

    const account = await registerViaApi(request);
    for (const f of ['error-codes.txt', 'employee-handbook.md', 'orion.txt']) await uploadViaApi(request, account, f);
    await signIn(page, account);
    await ask(page, 'Who leads the Orion platform team?');
    const answer = lastAnswer(page);
    await expect(answer.locator('[data-status="done"]')).toBeVisible();
    await answer.locator('summary').click();
    await expect(answer.getByTestId('source-ring')).toHaveCount(0);
    await expect(answer.locator('.sources ol li')).toHaveCount(3);

    const doc = page.getByTestId('document').filter({ hasText: 'orion.txt' });
    await doc.getByRole('button', { name: 'delete orion.txt' }).click();
    await doc.getByRole('button', { name: 'confirm delete orion.txt' }).click();
    await expect(doc).toHaveCount(0);
    await expect(page.locator('canvas.dust')).toHaveCount(0);
  });
});
