'use client';

import { FormEvent, KeyboardEvent, memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { useVirtualizer } from '@tanstack/react-virtual';
import { DocumentItem, QueryMeta } from '@/lib/api';
import { StageEvent, streamQuery } from '@/lib/query-stream';
import { useReducedMotion } from '@/lib/motion';
import Pipeline from './Pipeline';
import SourceRing from './SourceRing';

type Status = 'streaming' | 'reconnecting' | 'done' | 'stopped' | 'error';

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Assistant messages remember what they answered, so they can be retried. */
  question?: string;
  documentIds?: string[];
  meta?: QueryMeta;
  stats?: Record<string, any>;
  /** Server-reported pipeline progress for the "agentic build" view. */
  stages?: StageEvent[];
  status?: Status;
  notice?: string;
  error?: string;
  retryable?: boolean;
  /** Epoch ms before which a rate-limited retry is pointless. */
  retryAt?: number;
}

interface Props {
  selected: Set<string>;
  docs: DocumentItem[];
  onAnswered: () => void;
}

const SUGGESTIONS = ['Summarize the key points of my documents', 'What does error code ERR-5003 mean?', 'Who owns Project Orion?'];
const BOTTOM_THRESHOLD_PX = 80;
let idSeq = 0;
const newId = () => `m${Date.now().toString(36)}${(idSeq++).toString(36)}`;

export default function Chat({ selected, docs, onAnswered }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [politeMsg, setPoliteMsg] = useState('');
  const [alertMsg, setAlertMsg] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const atBottomRef = useRef(true);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;

  // --- token batching: coalesce streamed tokens into one state update per animation frame ---
  const pendingTokens = useRef(new Map<string, string>());
  const frame = useRef<number | null>(null);
  const flushTokens = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    const pending = pendingTokens.current;
    if (!pending.size) return;
    const batch = new Map(pending);
    pending.clear();
    setMessages((ms) => ms.map((m) => (batch.has(m.id) ? { ...m, content: m.content + batch.get(m.id) } : m)));
  }, []);
  const queueToken = useCallback(
    (id: string, t: string) => {
      pendingTokens.current.set(id, (pendingTokens.current.get(id) ?? '') + t);
      if (frame.current === null) frame.current = requestAnimationFrame(flushTokens);
    },
    [flushTokens],
  );
  const dropTokens = (id: string) => pendingTokens.current.delete(id);

  const patch = useCallback((id: string, fn: (m: Message) => Message) => {
    setMessages((ms) => ms.map((m) => (m.id === id ? fn(m) : m)));
  }, []);

  // --- virtualization: only the visible messages (plus overscan) are in the DOM ---
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (messagesRef.current[i]?.role === 'user' ? 64 : 200),
    getItemKey: (i) => messagesRef.current[i]?.id ?? i,
    overscan: 6,
  });

  // Stick to the bottom while new content arrives, unless the user scrolled up to read.
  const totalSize = virtualizer.getTotalSize();
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages, totalSize]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_THRESHOLD_PX;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
  };

  const jumpToLatest = () => {
    atBottomRef.current = true;
    setAtBottom(true);
    if (messages.length) virtualizer.scrollToIndex(messages.length - 1, { align: 'end' });
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  };

  // --- streaming ---
  const run = useCallback(
    async (aid: string, question: string, documentIds: string[] | undefined) => {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setBusyId(aid);
      setAlertMsg('');
      setPoliteMsg('Generating answer…');
      const outcome = await streamQuery(
        question,
        documentIds,
        {
          onStage: (e) => patch(aid, (m) => ({ ...m, stages: [...(m.stages ?? []), e] })),
          onMeta: (meta) => patch(aid, (m) => ({ ...m, meta, status: 'streaming', notice: undefined })),
          onToken: (t) => queueToken(aid, t),
          onDone: (stats) => {
            flushTokens();
            patch(aid, (m) => ({ ...m, stats }));
          },
          onRetry: ({ attempt, maxAttempts, reason }) => {
            dropTokens(aid);
            const notice = `Connection problem (${reason}). Retrying, attempt ${attempt} of ${maxAttempts}…`;
            patch(aid, (m) => ({ ...m, content: '', meta: undefined, stages: [], status: 'reconnecting', notice }));
            setPoliteMsg(notice);
          },
          onWaitingForNetwork: () => {
            const notice = 'You are offline. Waiting for the connection to come back…';
            patch(aid, (m) => ({ ...m, status: 'reconnecting', notice }));
            setPoliteMsg(notice);
          },
        },
        { signal: ctrl.signal },
      );
      flushTokens();

      if (outcome.kind === 'done') {
        patch(aid, (m) => ({ ...m, status: 'done', notice: undefined }));
        const m = messagesRef.current.find((x) => x.id === aid);
        const n = m?.meta?.sources.length ?? 0;
        const cached = m?.meta?.cache && m.meta.cache !== 'miss' ? ' from cache' : '';
        setPoliteMsg(`Answer ready${cached}. ${n} source${n === 1 ? '' : 's'}.`);
      } else if (outcome.kind === 'aborted') {
        dropTokens(aid);
        patch(aid, (m) => ({ ...m, status: 'stopped', notice: undefined, retryable: true }));
        setPoliteMsg('Stopped. The partial answer is kept; you can retry.');
      } else {
        const { error, retryable } = outcome;
        const retryAt = error.retryAfterSeconds ? Date.now() + error.retryAfterSeconds * 1000 : undefined;
        patch(aid, (m) => ({ ...m, status: 'error', notice: undefined, error: error.message, retryable, retryAt }));
        setAlertMsg(`Error: ${error.message}`);
      }
      if (abortRef.current === ctrl) abortRef.current = null;
      setBusyId(null);
      onAnswered();
    },
    [flushTokens, onAnswered, patch, queueToken],
  );

  function ask(question: string) {
    const q = question.trim();
    if (!q || busyId) return;
    const documentIds = selected.size ? Array.from(selected) : undefined;
    const aid = newId();
    atBottomRef.current = true;
    setAtBottom(true);
    setMessages((ms) => [
      ...ms,
      { id: newId(), role: 'user', content: q },
      { id: aid, role: 'assistant', content: '', question: q, documentIds, status: 'streaming' },
    ]);
    setInput('');
    run(aid, q, documentIds);
  }

  const retry = useCallback(
    (m: Message) => {
      if (busyId || !m.question) return;
      patch(m.id, (x) => ({
        ...x,
        content: '',
        meta: undefined,
        stats: undefined,
        stages: [],
        error: undefined,
        retryAt: undefined,
        status: 'streaming',
      }));
      run(m.id, m.question, m.documentIds);
    },
    [busyId, patch, run],
  );

  const stop = () => abortRef.current?.abort();

  // Escape stops a running answer from anywhere on the page.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && abortRef.current) {
        e.preventDefault();
        abortRef.current.abort();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Test hook, compiled in only when NEXT_PUBLIC_E2E_HOOKS=1: seed a long history.
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_E2E_HOOKS !== '1') return;
    (window as any).__documind = {
      seedMessages(n: number) {
        const seeded: Message[] = [];
        for (let i = 0; i < n; i++) {
          seeded.push({ id: `seed-q${i}`, role: 'user', content: `Seeded question #${i + 1}` });
          seeded.push({
            id: `seed-a${i}`,
            role: 'assistant',
            content: `Seeded answer #${i + 1}. `.repeat(1 + (i % 6)),
            question: `Seeded question #${i + 1}`,
            status: 'done',
          });
        }
        setMessages(seeded);
      },
    };
  }, []);

  // --- feed keyboard navigation (WAI-ARIA feed pattern) ---
  // Index we are moving focus to. Key presses that arrive before the target has
  // rendered (fast key repeat over virtualized rows) continue from here.
  const focusTarget = useRef<number | null>(null);
  const focusIndex = (i: number) => {
    if (i < 0 || i >= messages.length) return;
    focusTarget.current = i;
    atBottomRef.current = false;
    virtualizer.scrollToIndex(i, { align: 'auto' });
    const tryFocus = (left: number) => {
      if (focusTarget.current !== i) return; // superseded by a newer key press
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-index="${i}"]`);
      if (el) {
        el.focus({ preventScroll: true });
        focusTarget.current = null;
      } else if (left > 0) requestAnimationFrame(() => tryFocus(left - 1));
    };
    requestAnimationFrame(() => tryFocus(10));
  };

  function onFeedKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const article = e.target as HTMLElement;
    if (!article.dataset || article.dataset.index === undefined) return;
    const i = focusTarget.current ?? Number(article.dataset.index);
    if (e.key === 'PageDown' || (e.key === 'ArrowDown' && e.altKey)) {
      e.preventDefault();
      focusIndex(i + 1);
    } else if (e.key === 'PageUp' || (e.key === 'ArrowUp' && e.altKey)) {
      e.preventDefault();
      focusIndex(i - 1);
    } else if (e.key === 'End' && e.ctrlKey) {
      e.preventDefault();
      composerRef.current?.focus();
    } else if (e.key === 'Home' && e.ctrlKey) {
      e.preventDefault();
      focusIndex(0);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    ask(input);
  }

  function onComposerKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      ask(input);
    } else if (e.key === 'PageUp' && messages.length) {
      e.preventDefault();
      focusIndex(messages.length - 1);
    }
  }

  const ready = docs.filter((d) => d.status === 'ready').length;
  const items = virtualizer.getVirtualItems();

  return (
    <section className="chat" aria-label="Chat">
      <div className="messages" ref={scrollRef} onScroll={onScroll}>
        {messages.length === 0 ? (
          <div className="welcome">
            <h2>Ask your documents anything</h2>
            <p className="muted">
              {ready
                ? `Searching ${selected.size ? `${selected.size} selected` : `all ${ready}`} indexed document${ready === 1 ? '' : 's'} with hybrid BM25 + vector retrieval.`
                : 'Upload a document to get started.'}
            </p>
            {ready > 0 && (
              <div className="suggestions">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" onClick={() => ask(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            role="feed"
            aria-label="Conversation"
            aria-busy={busyId !== null}
            className="feed"
            style={{ height: totalSize }}
            onKeyDown={onFeedKeyDown}
          >
            {items.map((vi) => {
              const m = messages[vi.index];
              return (
                <article
                  key={vi.key}
                  data-index={vi.index}
                  ref={virtualizer.measureElement}
                  className={`msg ${m.role}`}
                  tabIndex={0}
                  aria-posinset={vi.index + 1}
                  aria-setsize={messages.length}
                  aria-labelledby={`${m.id}-label`}
                  style={{ transform: `translateY(${vi.start}px)` }}
                >
                  <span id={`${m.id}-label`} className="sr-only">
                    {m.role === 'user' ? 'You asked' : 'DocuMind answered'}
                  </span>
                  {m.role === 'user' ? (
                    <div className="bubble">{m.content}</div>
                  ) : (
                    <AssistantMessage m={m} busy={busyId !== null} onRetry={retry} />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {!atBottom && messages.length > 0 && (
        <button type="button" className="jump" onClick={jumpToLatest}>
          ↓ Jump to latest
        </button>
      )}

      <div className="sr-only" role="status" aria-live="polite" data-testid="chat-status">
        {politeMsg}
      </div>
      <div className="sr-only" role="alert" data-testid="chat-alert">
        {alertMsg}
      </div>

      <form className="composer" onSubmit={submit} aria-label="Ask a question">
        {selected.size > 0 && (
          <div className="scope small" id="composer-scope">
            Scoped to {selected.size} selected document(s)
          </div>
        )}
        <div className="composer-row">
          <label htmlFor="composer" className="sr-only">
            Question
          </label>
          <textarea
            id="composer"
            ref={composerRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onComposerKey}
            placeholder="Ask a question… (Enter to send, Shift+Enter for newline)"
            rows={2}
            maxLength={2000}
            aria-describedby={`composer-help${selected.size ? ' composer-scope' : ''}`}
          />
          <span id="composer-help" className="sr-only">
            Enter sends, Shift+Enter adds a new line, Escape stops an answer, Page Up moves to the latest message.
          </span>
          {busyId ? (
            <button type="button" className="secondary" onClick={stop}>
              Stop
            </button>
          ) : (
            <button className="primary" disabled={!input.trim()}>
              Ask
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

const AssistantMessage = memo(function AssistantMessage({
  m,
  busy,
  onRetry,
}: {
  m: Message;
  busy: boolean;
  onRetry: (m: Message) => void;
}) {
  const [showDebug, setShowDebug] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const reduced = useReducedMotion();
  const [view, setView] = useState<'ring' | 'list' | null>(null);
  const cache = m.meta?.cache;
  const waiting = m.retryAt !== undefined && now < m.retryAt;

  useEffect(() => {
    if (!m.retryAt) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [m.retryAt]);

  const streaming = m.status === 'streaming' || m.status === 'reconnecting';
  // Ring (cylinder carousel) for 3+ sources unless the user prefers reduced motion.
  const sourceView = view ?? (!reduced && (m.meta?.sources.length ?? 0) >= 3 ? 'ring' : 'list');
  return (
    <div className="answer" data-status={m.status}>
      {(cache || m.stats) && (
        <div className="answer-tags small">
          {cache === 'miss' ? (
            <span className="tag">live answer</span>
          ) : cache ? (
            <span className="tag cache">
              {cache === 'exact' ? 'exact cache hit' : `semantic cache hit (${((m.meta?.similarity ?? 0) * 100).toFixed(1)}% similar)`}
            </span>
          ) : null}
          {m.stats?.totalMs !== undefined && <span className="muted">{m.stats.totalMs} ms</span>}
          {m.stats?.usage && <span className="muted">{m.stats.usage.promptTokens + m.stats.usage.completionTokens} tokens</span>}
        </div>
      )}
      <Pipeline stages={m.stages ?? []} meta={m.meta} stats={m.stats} status={m.status} />
      {m.notice && (
        <div className="notice small" data-testid="stream-notice">
          {m.notice}
        </div>
      )}
      <div className="markdown">
        {m.content ? <ReactMarkdown>{m.content}</ReactMarkdown> : streaming ? <span className="typing">Thinking…</span> : null}
        {streaming && m.content && (
          <span className="cursor" aria-hidden="true">
            ▍
          </span>
        )}
      </div>
      {m.status === 'stopped' && <div className="muted small">Stopped.</div>}
      {m.error && <div className="error">{m.error}</div>}
      {(m.status === 'stopped' || (m.status === 'error' && m.retryable)) && (
        <button type="button" className="link small" disabled={busy || waiting} onClick={() => onRetry(m)}>
          {waiting ? `Retry in ${Math.ceil((m.retryAt! - now) / 1000)}s` : 'Retry'}
        </button>
      )}
      {m.meta && m.meta.sources.length > 0 && (
        <details className="sources">
          <summary>
            {m.meta.sources.length} source{m.meta.sources.length === 1 ? '' : 's'}
          </summary>
          {m.meta.sources.length >= 3 && (
            <div className="view-toggle small" role="group" aria-label="Sources view">
              <button type="button" className="link small" aria-pressed={sourceView === 'ring'} onClick={() => setView('ring')}>
                Ring view
              </button>
              <button type="button" className="link small" aria-pressed={sourceView === 'list'} onClick={() => setView('list')}>
                List view
              </button>
            </div>
          )}
          {sourceView === 'ring' ? (
            <SourceRing sources={m.meta.sources} />
          ) : (
          <ol>
            {m.meta.sources.map((s) => (
              <li key={`${s.documentId}-${s.chunkIndex}`}>
                <div className="source-head small">
                  <strong>[{s.index}]</strong> {s.filename} <span className="muted">· chunk {s.chunkIndex}</span>
                </div>
                <div className="snippet small">{s.snippet}</div>
              </li>
            ))}
          </ol>
          )}
          {m.meta.retrieval && m.meta.retrieval.length > 0 && (
            <>
              <button type="button" className="link small" aria-expanded={showDebug} onClick={() => setShowDebug(!showDebug)}>
                {showDebug ? 'Hide' : 'Show'} retrieval scores
              </button>
              {showDebug && (
                <table className="debug small">
                  <caption className="sr-only">Retrieval scores per source</caption>
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      <th scope="col">vector rank</th>
                      <th scope="col">cosine</th>
                      <th scope="col">BM25 rank</th>
                      <th scope="col">BM25</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.meta.retrieval.map((r, i) => (
                      <tr key={i}>
                        <th scope="row">[{r.index ?? i + 1}]</th>
                        <td>{r.vectorRank ?? '—'}</td>
                        <td>{r.similarity ?? '—'}</td>
                        <td>{r.keywordRank ?? '—'}</td>
                        <td>{r.bm25 ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </details>
      )}
    </div>
  );
});
