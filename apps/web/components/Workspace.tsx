'use client';

import { useCallback, useEffect, useState } from 'react';
import Chat from './Chat';
import DocumentPanel from './DocumentPanel';
import { DocumentItem, Usage, User, api } from '@/lib/api';

export default function Workspace({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const loadUsage = useCallback(() => {
    api<Usage>('/query/usage').then(setUsage).catch(() => undefined);
  }, []);

  useEffect(() => {
    loadUsage();
    const t = setInterval(loadUsage, 10000);
    return () => clearInterval(t);
  }, [loadUsage]);

  const pct = usage ? Math.round((usage.llmTokens.remaining / usage.llmTokens.capacity) * 100) : null;

  return (
    <div className="workspace">
      <a
        href="#composer"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('composer')?.focus();
        }}
      >
        Skip to question box
      </a>
      <aside className="sidebar" aria-label="Documents and account">
        <header className="sidebar-head">
          <h1 className="brand">
            <span className="logo" aria-hidden="true">
              ◆
            </span>{' '}
            DocuMind
          </h1>
        </header>
        <DocumentPanel selected={selected} onSelectedChange={setSelected} onDocsChange={setDocs} onAnnounce={setAnnouncement} />
        <footer className="sidebar-foot small">
          {usage && pct !== null && (
            <div className="usage">
              <div className="usage-label" id="usage-label">
                <span>LLM budget</span>
                <span className="muted">
                  {usage.llmTokens.remaining.toLocaleString()} / {usage.llmTokens.capacity.toLocaleString()}
                </span>
              </div>
              <div
                className="progress"
                role="progressbar"
                aria-labelledby="usage-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                aria-valuetext={`${pct}% of your LLM token budget left. Refills continuously; cache hits are free.`}
              >
                <div style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
          <div className="account">
            <span className="muted" title={user.email}>
              {user.email}
            </span>
            <button type="button" className="link small" onClick={onLogout}>
              Sign out
            </button>
          </div>
        </footer>
      </aside>
      <main className="main" id="main">
        <Chat selected={selected} docs={docs} onAnswered={loadUsage} />
      </main>
      <div className="sr-only" role="status" aria-live="polite" data-testid="docs-status">
        {announcement}
      </div>
    </div>
  );
}
