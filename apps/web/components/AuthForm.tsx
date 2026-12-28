'use client';

import { FormEvent, useRef, useState } from 'react';
import { User, api, session } from '@/lib/api';

export default function AuthForm({ onAuthed }: { onAuthed: (u: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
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
      onAuthed(res.user);
    } catch (err: any) {
      setError(err.message);
      emailRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  const title = mode === 'login' ? 'Sign in to DocuMind' : 'Create your DocuMind account';

  return (
    <main className="auth">
      <form className="auth-card" onSubmit={submit} aria-labelledby="auth-title" aria-busy={busy} noValidate={false}>
        <div className="brand" aria-hidden="true">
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
        <button className="primary" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setError(null);
          }}
        >
          {mode === 'login' ? 'No account? Create one' : 'Have an account? Sign in'}
        </button>
      </form>
    </main>
  );
}
