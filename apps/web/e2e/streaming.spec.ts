import { expect, test } from '@playwright/test';
import { ask, lastAnswer, registerViaApi, signIn, uploadViaApi } from './helpers';

test.beforeEach(async ({ page, request }) => {
  const account = await registerViaApi(request);
  await uploadViaApi(request, account, 'error-codes.txt');
  await signIn(page, account);
});

test('streams an answer with sources, then serves the repeat from cache', async ({ page }) => {
  await ask(page, 'Which ticket queue handles ERR-9100?');
  const answer = lastAnswer(page);
  await expect(answer.locator('[data-status="done"]')).toBeVisible();
  await expect(answer).toContainText('According to the documents'); // offline mock LLM answer
  await expect(answer.getByText('live answer')).toBeVisible();
  await expect(answer.getByText(/\d+ sources?/)).toBeVisible();
  await expect(page.getByTestId('chat-status')).toHaveText(/Answer ready\. \d+ sources?\./);

  await ask(page, 'which ticket queue handles err-9100');
  await expect(lastAnswer(page).getByText('exact cache hit')).toBeVisible();
});

test('Escape cancels mid-stream, keeps the partial answer and can retry', async ({ page }) => {
  await ask(page, 'What does ERR-5003 mean?');
  const answer = lastAnswer(page);
  await expect(answer.locator('.markdown')).toContainText('According', { timeout: 10_000 });
  await page.keyboard.press('Escape');

  await expect(answer.locator('[data-status="stopped"]')).toBeVisible();
  await expect(answer.getByText('Stopped.')).toBeVisible();
  const partial = await answer.locator('.markdown').innerText();
  expect(partial.length).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Ask' })).toBeVisible(); // composer is usable again

  await answer.getByRole('button', { name: 'Retry' }).click();
  await expect(answer.locator('[data-status="done"]')).toBeVisible();
  await expect(answer).toContainText('ERR-5003');
});

test('Stop button cancels the request', async ({ page }) => {
  await ask(page, 'What does ERR-4012 mean?');
  await expect(lastAnswer(page).locator('.markdown')).toContainText('According');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(lastAnswer(page).locator('[data-status="stopped"]')).toBeVisible();
});

test('a dropped connection mid-stream is retried automatically', async ({ page }) => {
  let calls = 0;
  await page.route('**/query/stream', async (route) => {
    calls++;
    if (calls === 1) {
      // Server sends metadata and a few tokens, then the connection drops (no `done` event).
      const body =
        'event: meta\ndata: {"cache":"miss","sources":[]}\n\n' +
        'event: token\ndata: "Partial answer that will be "\n\n' +
        'event: token\ndata: "cut off"\n\n';
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body });
    }
    return route.continue();
  });

  await ask(page, 'Which ticket queue handles ERR-9100?');
  const answer = lastAnswer(page);
  await expect(answer.locator('[data-status="done"]')).toBeVisible();
  await expect(answer).toContainText('According to the documents');
  await expect(answer).not.toContainText('cut off'); // partial output from the failed attempt is discarded
  expect(calls).toBe(2);
});

test('a 503 is retried with backoff', async ({ page }) => {
  let calls = 0;
  await page.route('**/query/stream', async (route) => {
    calls++;
    if (calls <= 2) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"Service Unavailable"}' });
    return route.continue();
  });
  await ask(page, 'What does ERR-4012 mean?');
  await expect(lastAnswer(page).locator('[data-status="done"]')).toBeVisible({ timeout: 15_000 });
  expect(calls).toBe(3);
});

test('gives up after repeated failures and offers a manual retry', async ({ page }) => {
  await page.route('**/query/stream', (route) =>
    route.fulfill({ status: 502, contentType: 'application/json', body: '{"message":"Bad gateway"}' }),
  );
  await ask(page, 'What does ERR-4012 mean?');
  const answer = lastAnswer(page);
  await expect(answer.locator('[data-status="error"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('chat-alert')).toHaveText('Error: Bad gateway');

  await page.unroute('**/query/stream');
  await answer.getByRole('button', { name: 'Retry' }).click();
  await expect(answer.locator('[data-status="done"]')).toBeVisible();
});

test('rate limit (429) is not auto-retried and the retry waits for Retry-After', async ({ page }) => {
  let calls = 0;
  await page.route('**/query/stream', (route) => {
    calls++;
    return route.fulfill({
      status: 429,
      headers: { 'retry-after': '2' },
      contentType: 'application/json',
      body: JSON.stringify({ statusCode: 429, message: 'LLM token budget exhausted.', retryAfterSeconds: 2 }),
    });
  });
  await ask(page, 'What does ERR-4012 mean?');
  const answer = lastAnswer(page);
  await expect(answer).toContainText('LLM token budget exhausted.');
  const retry = answer.getByRole('button', { name: /Retry/ });
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveText(/Retry in \ds/);
  expect(calls).toBe(1);

  await page.unroute('**/query/stream');
  await expect(retry).toBeEnabled({ timeout: 5_000 });
  await retry.click();
  await expect(answer.locator('[data-status="done"]')).toBeVisible();
});

test('waits while offline and resumes when the connection returns', async ({ page, context }) => {
  await context.setOffline(true);
  await ask(page, 'What does ERR-5003 mean?');
  const answer = lastAnswer(page);
  await expect(answer.getByTestId('stream-notice')).toContainText('offline');
  await context.setOffline(false);
  await expect(answer.locator('[data-status="done"]')).toBeVisible({ timeout: 15_000 });
  await expect(answer).toContainText('ERR-5003');
});
