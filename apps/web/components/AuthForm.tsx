'use client';

import { AnimationEvent, FormEvent, useRef, useState } from 'react';
import { User, api, session } from '@/lib/api';
import { prefersReducedMotion } from '@/lib/motion';
import FlyThrough from './auth/FlyThrough';
import LiquidReveal from './auth/LiquidReveal';

type Mode = 'login' | 'register';
type FlipPhase = 'idle' | 'out' | 'in';

export default function AuthForm({ onAuthed }: { onAuthed: (u: User) => void }) {
  const [mode, setMode] = useState<Mode>('login');
  const [phase, setPhase] = useState<FlipPhase>('idle');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ accessToken: string; user: User }>(`/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      session.save(res.accessToken, res.user);
      // Short hyperspace jump into the app while the workspace chunk downloads in parallel.
      const workspace = import('./Workspace');
      if (!prefersReducedMotion()) {
        const { playHyperspace } = await import('@/lib/effects/hyperspace');
        await playHyperspace();
      }
      await workspace.catch(() => undefined);
      onAuthed(res.user);
    } catch (err: any) {
      setError(err.message);
      emailRef.current?.focus();
      setBusy(false);
    }
  }

  // 3D card flip between "Sign in" and "Create account": the card turns edge-on,
  // the content swaps at 90°, and the other side turns into view.
  function switchMode() {
    setError(null);
    const next: Mode = mode === 'login' ? 'register' : 'login';
    if (prefersReducedMotion()) {
      setMode(next);
      return;
    }
    setPhase('out');
  }

  function onAnimationEnd(e: AnimationEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return;
    if (phase === 'out') {
      setMode((m) => (m === 'login' ? 'register' : 'login'));
      setPhase('in');
    } else if (phase === 'in') {
      setPhase('idle');
      emailRef.current?.focus();
    }
  }

  const title = mode === 'login' ? 'Sign in to DocuMind' : 'Create your DocuMind account';

  return (
    <main className="auth">
      <section className="hero" aria-hidden="true">
        <FlyThrough />
        <div className="hero-copy">
          <p className="hero-kicker">
            <span className="logo">◆</span> DocuMind
          </p>
          <p className="hero-title">
            <span className="reveal-line" style={{ animationDelay: '40ms' }}>
              Every answer,
            </span>
            <span className="reveal-line accent" style={{ animationDelay: '120ms' }}>
              cited from your documents.
            </span>
          </p>
          <p className="hero-sub reveal-line" style={{ animationDelay: '200ms' }}>
            Hybrid BM25 + vector search, streamed answers, sources you can check.
          </p>
          <LiquidReveal />
        </div>
      </section>

      <div className="auth-stage">
        <div className={`flip-card ${phase}`} onAnimationEnd={onAnimationEnd} data-mode={mode}>
          <form className="auth-card" onSubmit={submit} aria-labelledby="auth-title" aria-busy={busy}>
            <div className="brand auth-brand" aria-hidden="true">
              <span className="logo">◆</span> DocuMind
            </div>
            <h1 id="auth-title" className="auth-title">
              {title}
            </h1>
            <p className="muted">Ask questions across your documents. Answers cite their sources.</p>
            <label>
              Email
              <input
                ref={emailRef}
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'auth-error' : undefined}
              />
            </label>
            <label>
              Password
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                aria-invalid={error ? true : undefined}
                aria-describedby={`password-help${error ? ' auth-error' : ''}`}
              />
              <span id="password-help" className="muted small">
                At least 8 characters.
              </span>
            </label>
            {error && (
              <div className="error" id="auth-error" role="alert">
                {error}
              </div>
            )}
            <button className="primary" disabled={busy || phase !== 'idle'}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
            <button type="button" className="link" onClick={switchMode} disabled={phase !== 'idle'}>
              {mode === 'login' ? 'No account? Create one' : 'Have an account? Sign in'}
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
