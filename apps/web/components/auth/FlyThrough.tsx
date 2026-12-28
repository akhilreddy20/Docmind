import type { CSSProperties } from 'react';

// Deterministic layout (no Math.random) so the prerendered HTML and the client match.
const PAGES = [
  ['handbook.pdf', -180, -70, -8],
  ['error-codes.txt', 150, -110, 6],
  ['orion-architecture.pdf', -60, 120, 3],
  ['q3-report.docx', 210, 90, -5],
  ['runbook.md', -230, 60, 10],
  ['pricing.csv', 40, -150, -3],
  ['contracts.pdf', 120, 160, 7],
  ['onboarding.html', -140, -160, -11],
  ['api-spec.json', 250, -20, 4],
  ['postmortem.md', -20, 30, -6],
] as const;

/**
 * 3D page flythrough: document pages fly from deep space toward the viewer.
 * CSS-only (transform + opacity keyframes), so it runs on the compositor and
 * costs no main-thread time. Decorative, hidden from assistive technology.
 */
export default function FlyThrough() {
  return (
    <div className="flythrough" aria-hidden="true">
      {PAGES.map(([name, x, y, rot], i) => (
        <div
          key={name}
          className="fly-page"
          style={{ '--i': i, '--x': `${x}px`, '--y': `${y}px`, '--rot': `${rot}deg` } as CSSProperties}
        >
          <span className="fly-name">{name}</span>
          <i />
          <i />
          <i className="short" />
          <i />
          <i className="short" />
        </div>
      ))}
    </div>
  );
}
