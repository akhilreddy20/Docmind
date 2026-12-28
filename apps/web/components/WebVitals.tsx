'use client';

import { useReportWebVitals } from 'next/web-vitals';

declare global {
  interface Window {
    __webVitals?: { name: string; value: number; rating?: string }[];
  }
}

/**
 * Collects Core Web Vitals (LCP, CLS, INP) plus FCP/TTFB from real page loads.
 * They are kept on window.__webVitals (read by the Playwright perf test) and,
 * when NEXT_PUBLIC_VITALS_DEBUG=1, logged to the console. Swap the body for a
 * navigator.sendBeacon() call to ship them to an analytics endpoint.
 */
export default function WebVitals() {
  useReportWebVitals((metric) => {
    const entry = { name: metric.name, value: metric.value, rating: (metric as any).rating };
    (window.__webVitals ??= []).push(entry);
    if (process.env.NEXT_PUBLIC_VITALS_DEBUG === '1') console.info('[web-vitals]', entry);
  });
  return null;
}
