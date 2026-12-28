// Lighthouse (5 runs, median) against a production build, mobile and desktop presets.
// Usage: npm i --no-save lighthouse@12 && node perf/lighthouse.mjs [auth.json|-] [label]
// auth.json ({token,user}) opens the signed-in workspace instead of the sign-in page.
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';
import { chromium } from '@playwright/test';
import fs from 'fs';

const URL = process.env.WEB_URL ?? 'http://localhost:3000/';
const auth = process.argv[2] && process.argv[2] !== '-' ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : null;
const runs = 5;
const out = {};

for (const formFactor of ['mobile', 'desktop']) {
  const results = [];
  for (let i = 0; i < runs; i++) {
    const dir = fs.mkdtempSync('/tmp/lhprof-');
    const ctx = await chromium.launchPersistentContext(dir, {
      executablePath: process.env.PW_CHROMIUM_PATH || undefined,
      args: ['--remote-debugging-port=9333', '--no-sandbox'],
      headless: true,
    });
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(URL);
    await page.evaluate((a) => {
      localStorage.clear();
      if (a) {
        localStorage.setItem('documind.token', a.token);
        localStorage.setItem('documind.user', JSON.stringify(a.user));
      }
    }, auth);
    await page.goto('about:blank');
    const flags = { port: 9333, output: 'json', logLevel: 'error', disableStorageReset: true, onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'] };
    const config = formFactor === 'desktop' ? desktopConfig : undefined;
    const r = await lighthouse(URL, flags, config);
    const lhr = r.lhr;
    results.push({
      perf: lhr.categories.performance.score * 100,
      a11y: lhr.categories.accessibility.score * 100,
      bp: lhr.categories['best-practices'].score * 100,
      seo: lhr.categories.seo.score * 100,
      fcp: lhr.audits['first-contentful-paint'].numericValue,
      lcp: lhr.audits['largest-contentful-paint'].numericValue,
      tbt: lhr.audits['total-blocking-time'].numericValue,
      cls: lhr.audits['cumulative-layout-shift'].numericValue,
      si: lhr.audits['speed-index'].numericValue,
      js: Math.round(lhr.audits['total-byte-weight'].numericValue / 1024),
      failedA11y: Object.values(lhr.audits).filter((a) => a.score === 0 && lhr.categories.accessibility.auditRefs.some((r) => r.id === a.id)).map((a) => a.id),
    });
    await ctx.close();
  }
  const med = (k) => {
    const v = results.map((r) => r[k]).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  };
  out[formFactor] = Object.fromEntries(['perf', 'a11y', 'bp', 'seo', 'fcp', 'lcp', 'tbt', 'cls', 'si', 'js'].map((k) => [k, med(k)]));
  out[formFactor].failedA11y = [...new Set(results.flatMap((r) => r.failedA11y))];
}
console.log(JSON.stringify({ label: process.argv[3], ...out }, null, 1));
