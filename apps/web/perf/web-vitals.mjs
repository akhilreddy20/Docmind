// Field-style Core Web Vitals for a real session: load, seed a 2,000-message history,
// type and send questions (streamed answers), scroll the history, open sources.
// CPU throttled 4x to approximate a mid-range phone. Needs a build with NEXT_PUBLIC_E2E_HOOKS=1.
// Usage: node perf/web-vitals.mjs auth.json [historyPairs=1000]   (0 = no seeded history)
import { chromium } from '@playwright/test';
import fs from 'fs';

const auth = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const RUNS = 5;
const SEED = Number(process.argv[3] ?? 1000);
const rows = [];

for (let run = 0; run < RUNS; run++) {
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH || undefined });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((a) => {
    localStorage.setItem('documind.token', a.token);
    localStorage.setItem('documind.user', JSON.stringify(a.user));
    window.__longTasks = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__longTasks.push(e.duration))).observe({ type: 'longtask', buffered: true });
  }, auth);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.goto(process.env.WEB_URL ?? 'http://localhost:3000/');
  await page.getByRole('textbox', { name: 'Question' }).waitFor();
  if (SEED) {
    await page.waitForFunction(() => window.__documind?.seedMessages);
    await page.evaluate((n) => window.__documind.seedMessages(n), SEED);
    await page.getByText(`Seeded question #${SEED}`).waitFor();
  }
  await page.waitForTimeout(0);
  const domNodes = await page.evaluate(() => document.getElementsByTagName('*').length);
  const articles = await page.locator('article').count();

  const box = page.getByRole('textbox', { name: 'Question' });
  for (const q of ['What does ERR-5003 mean?', 'Who leads the Orion platform team?', 'How many PTO days accrue monthly?']) {
    await box.click();
    await page.keyboard.type(q, { delay: 30 });
    await page.keyboard.press('Enter');
    await page.locator('article').last().locator('[data-status="done"]').waitFor({ timeout: 20000 });
  }
  // Scroll through the long history with the wheel.
  await page.locator('.messages').hover();
  for (let i = 0; i < 15; i++) await page.mouse.wheel(0, -1500);
  for (let i = 0; i < 15; i++) await page.mouse.wheel(0, 1500);
  await page.getByRole('button', { name: /Jump to latest/ }).click().catch(() => {});
  await page.locator('article').last().getByText(/sources?/).first().click().catch(() => {});
  await page.waitForTimeout(500);

  // Report-on-hide, like a real tab switch.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(300);
  const vitals = await page.evaluate(() => window.__webVitals ?? []);
  const longTasks = await page.evaluate(() => window.__longTasks);
  const last = (n) => [...vitals].reverse().find((v) => v.name === n)?.value;
  rows.push({ LCP: last('LCP'), CLS: last('CLS'), INP: last('INP'), FCP: last('FCP'), TTFB: last('TTFB'), domNodes, articles, maxLongTask: Math.max(0, ...longTasks) });
  await browser.close();
}
const med = (k) => { const v = rows.map((r) => r[k]).filter((x) => x !== undefined).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
console.log(JSON.stringify({ runs: rows, median: Object.fromEntries(Object.keys(rows[0]).map((k) => [k, med(k)])) }, null, 1));
