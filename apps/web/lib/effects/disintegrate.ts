/**
 * Particle disintegration ("dust") for a removed element.
 * The element's text and box are rasterized onto an offscreen canvas (using the
 * element's own fonts, colors and text positions), sampled into particles, and
 * blown away to the upper right while the real element is hidden.
 * No html2canvas: only text runs, background and border are drawn, which is all
 * a document row contains.
 */
export function disintegrate(el: HTMLElement, durationMs = 750): Promise<void> {
  return new Promise((resolve) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return resolve();
    const dpr = 1; // particles do not need retina resolution
    const pad = 120;
    const off = document.createElement('canvas');
    off.width = Math.ceil(rect.width);
    off.height = Math.ceil(rect.height);
    const octx = off.getContext('2d', { willReadFrequently: true });
    if (!octx) return resolve();

    // 1. Rasterize box + text runs.
    const cs = getComputedStyle(el);
    octx.fillStyle = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : 'transparent';
    octx.fillRect(0, 0, off.width, off.height);
    octx.strokeStyle = cs.borderTopColor;
    octx.lineWidth = 1;
    octx.strokeRect(0.5, 0.5, off.width - 1, off.height - 1);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent?.trim();
      const parent = n.parentElement;
      if (!text || !parent || parent.closest('.sr-only')) continue;
      const pcs = getComputedStyle(parent);
      if (pcs.visibility === 'hidden' || pcs.display === 'none') continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      octx.font = `${pcs.fontWeight} ${pcs.fontSize} ${pcs.fontFamily}`;
      octx.fillStyle = pcs.color;
      octx.textBaseline = 'middle';
      octx.fillText(text, r.left - rect.left, r.top - rect.top + r.height / 2, r.width + 2);
    }

    // 2. Sample opaque pixels into particles (step keeps the count around 1-2k).
    const { data } = octx.getImageData(0, 0, off.width, off.height);
    const step = Math.max(2, Math.round(Math.sqrt((off.width * off.height) / 1600)));
    const ps: { x: number; y: number; vx: number; vy: number; c: string; delay: number }[] = [];
    for (let y = 0; y < off.height; y += step) {
      for (let x = 0; x < off.width; x += step) {
        const i = (y * off.width + x) * 4;
        if (data[i + 3] < 40) continue;
        ps.push({
          x,
          y,
          vx: 0.6 + Math.random() * 1.8,
          vy: -0.4 - Math.random() * 1.4,
          c: `rgba(${data[i]},${data[i + 1]},${data[i + 2]},`,
          delay: (x / off.width) * 0.45 + Math.random() * 0.15, // sweep left-to-right
        });
      }
    }

    // 3. Animate on an overlay canvas; hide the real element.
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.className = 'dust';
    canvas.width = (rect.width + pad * 2) * dpr;
    canvas.height = (rect.height + pad * 2) * dpr;
    Object.assign(canvas.style, {
      left: `${rect.left - pad}px`,
      top: `${rect.top - pad}px`,
      width: `${rect.width + pad * 2}px`,
      height: `${rect.height + pad * 2}px`,
    });
    document.body.appendChild(canvas);
    el.style.visibility = 'hidden';
    const ctx = canvas.getContext('2d')!;
    const start = performance.now();
    const size = step;

    const frame = (now: number) => {
      const t = (now - start) / durationMs;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of ps) {
        const local = Math.max(0, (t - p.delay) / (1 - p.delay * 0.5));
        const k = local * 60;
        const alpha = local <= 0 ? 1 : Math.max(0, 1 - local);
        if (alpha <= 0) continue;
        const x = pad + p.x + p.vx * k + Math.sin(p.y + k * 0.15) * local * 4;
        const y = pad + p.y + p.vy * k;
        ctx.fillStyle = `${p.c}${alpha})`;
        ctx.fillRect(x, y, size, size);
      }
      if (t < 1.25) requestAnimationFrame(frame);
      else {
        canvas.remove();
        resolve();
      }
    };
    requestAnimationFrame(frame);
  });
}
