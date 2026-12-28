'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import AuthForm from '@/components/AuthForm';
import { User, session } from '@/lib/api';

/** Static shell rendered into the prerendered HTML, so first paint is never blank. */
function Shell() {
  return (
    <div className="shell" aria-busy="true">
      <div className="brand">
        <span className="logo" aria-hidden="true">
          ◆
        </span>{' '}
        DocuMind
      </div>
      <p className="muted">Loading…</p>
    </div>
  );
}

// The chat workspace (markdown renderer, virtualizer) is code-split: the sign-in page does not pay for it.
const Workspace = dynamic(() => import('@/components/Workspace'), { ssr: false, loading: Shell });

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setUser(session.token ? session.user : null);
    setReady(true);
    const onLogout = () => setUser(null);
    window.addEventListener('documind:logout', onLogout);
    return () => window.removeEventListener('documind:logout', onLogout);
  }, []);

  if (!ready) return <Shell />;
  if (!user) return <AuthForm onAuthed={setUser} />;
  return (
    <Workspace
      user={user}
      onLogout={() => {
        session.clear();
        setUser(null);
      }}
    />
  );
}
