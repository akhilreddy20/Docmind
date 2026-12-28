'use client';

import { useEffect, useRef } from 'react';
import { hasFinePointer, prefersReducedMotion } from '@/lib/motion';

/**
 * Liquid cursor reveal: a document shown "unread" (muted) on top of its
 * "answered" version (highlighted answer + citation). Three blobs follow the
 * cursor with different lag, forming a liquid trail that masks in the answered
 * layer. Until the visitor moves the mouse, the blobs wander and then settle on
 * the answer, so the effect also tells the product story on its own.
 *
 * Cost: one rAF loop that writes six CSS variables, stopped when idle,
 * off-screen or the tab is hidden. Reduced motion or touch: the answered layer
 * is simply shown.
 */
export default function LiquidReveal() {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    if (prefersReducedMotion()) {
      el.classList.add('static');
      return;
    }
    const blobs = [
      { x: 0, y: 0, k: 0.22 },
      { x: 0, y: 0, k: 0.12 },
      { x: 0, y: 0, k: 0.07 },
    ];
    let target = { x: 0, y: 0 };
    // The lead blob swells to cover the whole answer once it has settled on it.
    let radius = 74;
    let radiusTarget = 74;
    let raf = 0;
    let visible = true;
    let pointerInside = false;
    let autopilot = true;
    const t0 = performance.now();
    const AUTOPILOT_MS = 5200;
    const stack = el.querySelector<HTMLElement>('.liquid-stack')!;
    const answer = el.querySelector<HTMLElement>('.reveal .liquid-answer');

    // Blob coordinates are relative to the stacked layers, which carry the mask.
    const rect = () => stack.getBoundingClientRect();
    const answerPoint = () => {
      const r = rect();
      const a = answer?.getBoundingClientRect();
      return a ? { x: a.left - r.left + a.width / 2, y: a.top - r.top + a.height / 2 } : { x: r.width / 2, y: r.height / 2 };
    };
    {
      const r = rect();
      for (const b of blobs) Object.assign(b, { x: r.width * 0.2, y: r.height * 0.3 });
    }

    const tick = (now: number) => {
      raf = 0;
      if (!visible) return;
      if (autopilot && !pointerInside) {
        const r = rect();
        const t = (now - t0) / 1000;
        if (now - t0 < AUTOPILOT_MS) {
          target = { x: r.width * (0.5 + 0.38 * Math.sin(t * 1.1)), y: r.height * (0.5 + 0.32 * Math.sin(t * 1.7 + 1)) };
        } else {
          target = answerPoint(); // settle on the answer
        }
      }
      radiusTarget = !pointerInside && (!autopilot || now - t0 >= AUTOPILOT_MS) ? 175 : 74;
      radius += (radiusTarget - radius) * 0.08;
      stack.style.setProperty('--r0', `${radius.toFixed(1)}px`);
      let moving = false;
      blobs.forEach((b, i) => {
        b.x += (target.x - b.x) * b.k;
        b.y += (target.y - b.y) * b.k;
        if (Math.abs(target.x - b.x) + Math.abs(target.y - b.y) > 0.5) moving = true;
        stack.style.setProperty(`--x${i}`, `${b.x.toFixed(1)}px`);
        stack.style.setProperty(`--y${i}`, `${b.y.toFixed(1)}px`);
      });
      if (Math.abs(radiusTarget - radius) > 0.5) moving = true;
      if (moving || (autopilot && now - t0 < AUTOPILOT_MS)) raf = requestAnimationFrame(tick);
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };

    const onMove = (e: PointerEvent) => {
      if (!hasFinePointer()) return;
      const r = rect();
      target = { x: e.clientX - r.left, y: e.clientY - r.top };
      pointerInside = true;
      autopilot = false;
      kick();
    };
    const onLeave = () => {
      pointerInside = false;
      target = answerPoint();
      kick();
    };
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && document.visibilityState === 'visible';
      if (visible) kick();
    });
    io.observe(el);
    const onVis = () => {
      visible = document.visibilityState === 'visible';
      if (visible) kick();
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    document.addEventListener('visibilitychange', onVis);
    // Start after first paint so the effect never competes with page load.
    const start = window.setTimeout(kick, 400);
    return () => {
      window.clearTimeout(start);
      cancelAnimationFrame(raf);
      io.disconnect();
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const doc = (answered: boolean) => (
    <>
      <div className="liquid-file">error-codes.txt</div>
      <p>ERR-4012: Card declined by issuing bank. The customer should contact their bank.</p>
      <p>
        ERR-5003: Upstream processor timeout.{' '}
        {answered ? (
          <mark className="liquid-answer">
            Safe to retry with the same idempotency key after 60 seconds <sup>[1]</sup>
          </mark>
        ) : (
          <span className="liquid-answer">
            Safe to retry with the same idempotency key after 60 seconds <sup className="ghost">[1]</sup>
          </span>
        )}
        .
      </p>
      <p>ERR-9100: Merchant account suspended. Escalate via queue RISK-OPS.</p>
    </>
  );

  return (
    <div className="liquid" ref={root} aria-hidden="true">
      <div className="liquid-q">
        <span>Q</span> Is it safe to retry ERR-5003?
      </div>
      <div className="liquid-stack">
        <div className="liquid-layer base">{doc(false)}</div>
        <div className="liquid-layer reveal">{doc(true)}</div>
      </div>
      <div className="liquid-hint">Move your cursor over the page to find the answer</div>
    </div>
  );
}
