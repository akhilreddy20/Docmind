// Summarises the Lighthouse CI runs in ./lhci-report (written by `lhci upload --target=filesystem`).
// Prints the median of every score and metric across runs (the same aggregation the
// budgets in lighthouserc.json use), adds a table to the GitHub job summary and emits a
// `::notice` annotation, so the numbers show on the PR without downloading artifacts.
import fs from 'fs';
import path from 'path';

const dir = process.argv[2] ?? './lhci-report';
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const median = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const load = (run) => JSON.parse(fs.readFileSync(fs.existsSync(run.jsonPath) ? run.jsonPath : path.join(dir, path.basename(run.jsonPath)), 'utf8'));

const rows = [];
for (const url of [...new Set(manifest.map((r) => r.url))]) {
  const lhrs = manifest.filter((r) => r.url === url).map(load);
  const score = (k) => Math.round(median(lhrs.map((l) => l.categories[k].score)) * 100);
  const metric = (id) => median(lhrs.map((l) => l.audits[id].numericValue));
  rows.push({
    url: new URL(url).pathname,
    runs: lhrs.length,
    performance: score('performance'),
    accessibility: score('accessibility'),
    bestPractices: score('best-practices'),
    seo: score('seo'),
    fcp: `${(metric('first-contentful-paint') / 1000).toFixed(1)} s`,
    lcp: `${(metric('largest-contentful-paint') / 1000).toFixed(1)} s`,
    tbt: `${Math.round(metric('total-blocking-time'))} ms`,
    cls: metric('cumulative-layout-shift').toFixed(3),
    version: lhrs[0].lighthouseVersion,
  });
}

const md = [
  '### Lighthouse (mobile, median of runs)',
  '',
  '| Page | Performance | Accessibility | Best practices | SEO | FCP | LCP | TBT | CLS |',
  '|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| \`${r.url}\` (${r.runs} runs) | ${r.performance} | ${r.accessibility} | ${r.bestPractices} | ${r.seo} | ${r.fcp} | ${r.lcp} | ${r.tbt} | ${r.cls} |`,
  ),
  '',
  `Lighthouse ${rows[0]?.version}. Budgets in \`apps/web/lighthouserc.json\` (median of runs) fail the job if performance < 90, accessibility < 95, best practices < 90, LCP > 2.5 s, TBT > 300 ms or CLS > 0.1.`,
].join('\n');

console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
for (const r of rows) {
  console.log(
    `::notice title=Lighthouse ${r.url}::Performance ${r.performance} · Accessibility ${r.accessibility} · Best practices ${r.bestPractices} · SEO ${r.seo} · LCP ${r.lcp} · TBT ${r.tbt} · CLS ${r.cls}`,
  );
}
