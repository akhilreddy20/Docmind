/**
 * Hyperspace jump: a full-screen canvas of star streaks that accelerate toward
 * the viewer, played for a moment after sign-in while the workspace chunk loads.
 * Pure canvas 2D, ~300 particles, removed as soon as it finishes.
 */
export function playHyperspace(durationMs = 650): Promise<void> {
  return new Promise((resolve) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.className = 'hyperspace';
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.remove();
      return resolve();
    }
    ctx.scale(dpr, dpr);
    const cx = w / 2;
    const cy = h / 2;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#3b5bdb';
    const stars = Array.from({ length: 320 }, () => ({
      a: Math.random() * Math.PI * 2,
      d: Math.random() * 40 + 2, // distance from centre
      v: Math.random() * 0.6 + 0.4,
      hue: Math.random() < 0.25,
    }));
    const start = performance.now();

    const frame = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const speed = 2 + 60 * t * t; // ease-in acceleration
      ctx.fillStyle = `rgba(8, 10, 24, ${0.35 + 0.4 * t})`;
      ctx.fillRect(0, 0, w, h);
      ctx.lineCap = 'round';
      for (const s of stars) {
        const prev = s.d;
        s.d += s.v * speed * (1 + s.d / 120);
        const x0 = cx + Math.cos(s.a) * prev;
        const y0 = cy + Math.sin(s.a) * prev;
        const x1 = cx + Math.cos(s.a) * s.d;
        const y1 = cy + Math.sin(s.a) * s.d;
        ctx.strokeStyle = s.hue ? accent : 'rgba(255,255,255,0.9)';
        ctx.lineWidth = 0.6 + s.d / 400;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        if (s.d > Math.hypot(w, h)) s.d = Math.random() * 20;
      }
      // Final flash into the app.
      if (t > 0.8) {
        ctx.fillStyle = `rgba(255,255,255,${(t - 0.8) * 4})`;
        ctx.fillRect(0, 0, w, h);
      }
      if (t < 1) requestAnimationFrame(frame);
      else {
        canvas.classList.add('done');
        setTimeout(() => canvas.remove(), 260);
        resolve();
      }
    };
    requestAnimationFrame(frame);
  });
}
