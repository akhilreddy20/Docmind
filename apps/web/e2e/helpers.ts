import { APIRequestContext, Page, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import path from 'path';

export const API_URL = process.env.API_URL ?? 'http://localhost:4000';
export const FIXTURES = path.join(__dirname, 'fixtures');

export interface Account {
  token: string;
  user: { id: string; email: string };
}

let seq = 0;
export function uniqueEmail(prefix = 'e2e') {
  return `${prefix}-${Date.now()}-${process.pid}-${seq++}@example.com`;
}

/** Register through the API (faster than the UI) for tests that are not about auth. */
export async function registerViaApi(request: APIRequestContext): Promise<Account> {
  const res = await request.post(`${API_URL}/auth/register`, {
    data: { email: uniqueEmail(), password: 'password123' },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  return { token: body.accessToken, user: body.user };
}

/** Start the page already signed in. */
export async function signIn(page: Page, account: Account) {
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('documind.token', token);
    localStorage.setItem('documind.user', JSON.stringify(user));
  }, account);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /DocuMind/ })).toBeVisible();
}

/** Upload a fixture through the API and wait until the worker has indexed it. */
export async function uploadViaApi(request: APIRequestContext, account: Account, file: string) {
  const fs = await import('fs');
  const res = await request.post(`${API_URL}/documents`, {
    headers: { Authorization: `Bearer ${account.token}` },
    multipart: {
      files: { name: path.basename(file), mimeType: 'text/plain', buffer: fs.readFileSync(path.join(FIXTURES, file)) },
    },
  });
  expect(res.ok()).toBeTruthy();
  const [doc] = await res.json();
  await expect
    .poll(
      async () => {
        const r = await request.get(`${API_URL}/documents/${doc.id}`, { headers: { Authorization: `Bearer ${account.token}` } });
        return (await r.json()).status;
      },
      { timeout: 20_000 },
    )
    .toBe('ready');
  return doc;
}

export async function ask(page: Page, question: string) {
  const box = page.getByRole('textbox', { name: 'Question' });
  await box.fill(question);
  await box.press('Enter');
}

/** The last assistant answer in the conversation feed. */
export function lastAnswer(page: Page) {
  return page.getByRole('article', { name: 'DocuMind answered' }).last();
}

export async function expectNoSeriousA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`),
  ).toEqual([]);
}
