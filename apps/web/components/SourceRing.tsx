'use client';

import { KeyboardEvent, PointerEvent, useEffect, useRef, useState } from 'react';
import type { Source } from '@/lib/api';

const CARD_W = 250;

/**
 * Cylinder carousel of sources with click/drag momentum.
 * Cards sit on a 3D ring; drag (or flick) to spin it — it keeps spinning with
 * friction and snaps to the nearest source. Click a card to bring it to the
 * front; ←/→ or the buttons step through. Only transform/opacity change, and
 * the animation loop runs only while the ring moves.
 */
export default function SourceRing({ sources }: { sources: Source[] }) {
  const n = sources.length;
  // Cards sit on an arc of a cylinder with at least 6 slots, so neighbours stay
  // visible at the sides even when there are only 3 sources. The arc has ends:
  // spinning past them rubber-bands back.
  const slots = Math.max(n, 6);
  const step = 360 / slots;
  const radius = Math.round(CARD_W / 2 / Math.tan(Math.PI / slots)) + 34;
  const minRot = -(n - 1) * step;
  const ringRef = useRef<HTMLDivElement>(null);
  const cardsRef = useRef<(HTMLDivElement | null)[]>([]);
  const rot = useRef(0);
  const vel = useRef(0);
  const target = useRef<number | null>(0);
  const raf = useRef(0);
  const drag = useRef<{ x: number; t: number; moved: number } | null>(null);
  const [active, setActive] = useState(0);
  const [announce, setAnnounce] = useState('');

  const clampIdx = (i: number) => Math.min(n - 1, Math.max(0, i));
  const indexOf = (r: number) => clampIdx(Math.round(-r / step));

  const paint = () => {
    const ring = ringRef.current;
    if (!ring) return;
    ring.style.transform = `translateZ(${-radius}px) rotateY(${rot.current}deg)`;
    cardsRef.current.forEach((card, i) => {
      if (!card) return;
      // Angle of this card relative to the viewer: 0 = front.
      const a = ((((i * step + rot.current) % 360) + 540) % 360) - 180;
      const front = Math.cos((a * Math.PI) / 180);
      card.style.opacity = String(0.18 + 0.82 * Math.max(0, front) ** 1.5);
      card.style.filter = front > 0.92 ? 'none' : `blur(${((1 - front) * 1.6).toFixed(2)}px)`;
    });
  };

  const loop = () => {
    raf.current = 0;
    if (drag.current) return;
    const outOfBounds = rot.current > 0 || rot.current < minRot;
    if (Math.abs(vel.current) > 0.12 && !outOfBounds) {
      // Momentum phase: coast with friction.
      rot.current += vel.current;
      vel.current *= 0.94;
    } else {
      // Snap phase: spring toward the nearest card (or the requested one), rubber-banding at the ends.
      if (target.current === null || outOfBounds) target.current = -indexOf(rot.current) * step;
      vel.current = 0;
      const d = target.current - rot.current;
      rot.current += d * 0.16;
      if (Math.abs(d) < 0.05) {
        rot.current = target.current;
        paint();
        const idx = indexOf(rot.current);
        setActive(idx);
        return;
      }
    }
    paint();
    raf.current = requestAnimationFrame(loop);
  };
  const kick = () => {
    if (!raf.current) raf.current = requestAnimationFrame(loop);
  };

  useEffect(() => {
    paint();
    return () => cancelAnimationFrame(raf.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, radius]);

  const goTo = (i: number) => {
    const idx = clampIdx(i);
    target.current = -idx * step;
    vel.current = 0;
    setAnnounce(`Source ${idx + 1} of ${n}: ${sources[idx].filename}`);
    kick();
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, t: performance.now(), moved: 0 };
    vel.current = 0;
    target.current = null;
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const now = performance.now();
    const dx = e.clientX - d.x;
    // Resistance past the ends of the arc.
    const resist = rot.current > 0 || rot.current < minRot ? 0.35 : 1;
    const deg = dx * 0.32 * resist;
    rot.current += deg;
    // Velocity in degrees per frame (~16 ms), smoothed.
    vel.current = vel.current * 0.6 + (deg / Math.max(1, now - d.t)) * 16 * 0.4;
    d.x = e.clientX;
    d.t = now;
    d.moved += Math.abs(dx);
    paint();
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved < 5) {
      // A click, not a drag: bring the clicked card to the front.
      const card = (e.target as HTMLElement).closest<HTMLElement>('[data-card]');
      if (card) return goTo(Number(card.dataset.card));
    } else {
      const idx = indexOf(rot.current + vel.current * 14);
      setAnnounce(`Source ${idx + 1} of ${n}: ${sources[idx].filename}`);
    }
    target.current = null;
    kick();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      goTo(active + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goTo(active - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      goTo(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      goTo(n - 1);
    }
  };

  // Keep `active` in sync while a goTo is still animating.
  const shown = target.current !== null ? indexOf(target.current) : active;

  return (
    <div className="ring-wrap">
      <div
        className="ring-stage"
        role="group"
        aria-roledescription="carousel"
        aria-label="Sources"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        data-testid="source-ring"
      >
        <div className="ring" ref={ringRef}>
          {sources.map((s, i) => (
            <div
              key={`${s.documentId}-${s.chunkIndex}`}
              ref={(el) => {
                cardsRef.current[i] = el;
              }}
              className={`ring-card ${i === shown ? 'front' : ''}`}
              data-card={i}
              role="group"
              aria-roledescription="slide"
              aria-label={`Source ${i + 1} of ${n}: ${s.filename}`}
              aria-hidden={i === shown ? undefined : true}
              style={{ transform: `rotateY(${i * step}deg) translateZ(${radius}px)`, width: CARD_W }}
            >
              <div className="source-head small">
                <strong>[{s.index}]</strong> {s.filename} <span className="muted">· chunk {s.chunkIndex}</span>
              </div>
              <div className="ring-snippet small">{s.snippet}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="ring-controls small">
        <button type="button" className="link small" onClick={() => goTo(shown - 1)} aria-label="Previous source">
          ←
        </button>
        <span aria-hidden="true">
          {shown + 1} / {n}
        </span>
        <button type="button" className="link small" onClick={() => goTo(shown + 1)} aria-label="Next source">
          →
        </button>
        <span className="muted">drag to spin</span>
      </div>
      <span className="sr-only" aria-live="polite" data-testid="ring-status">
        {announce}
      </span>
    </div>
  );
}
