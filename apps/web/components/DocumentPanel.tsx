'use client';

import { DragEvent, useCallback, useEffect, useRef, useState } from 'react';
import { ACCEPTED_EXTENSIONS, DocumentItem, MAX_UPLOAD_MB, api, uploadFile, validateFile } from '@/lib/api';
import { prefersReducedMotion } from '@/lib/motion';

const UPLOAD_CONCURRENCY = 3;

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** An upload shown in the list immediately, before the server has answered. */
interface PendingUpload {
  key: string;
  file: File;
  progress: number; // 0..1 of bytes sent
  state: 'queued' | 'uploading' | 'error';
  error?: string;
  ctrl?: AbortController;
}

interface Props {
  selected: Set<string>;
  onSelectedChange: (s: Set<string>) => void;
  onDocsChange: (docs: DocumentItem[]) => void;
  onAnnounce: (msg: string) => void;
}

let uploadSeq = 0;

export default function DocumentPanel({ selected, onSelectedChange, onDocsChange, onAnnounce }: Props) {
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [queue, setQueue] = useState<{ waiting: number; active: number; workers: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const prevStatus = useRef(new Map<string, DocumentItem['status']>());
  const active = useRef(0);
  const pendingRef = useRef<PendingUpload[]>([]);
  pendingRef.current = pending;

  const applyDocs = useCallback(
    (list: DocumentItem[]) => {
      // Announce ingestion transitions for screen-reader users.
      for (const d of list) {
        const before = prevStatus.current.get(d.id);
        if (before && before !== d.status) {
          if (d.status === 'ready') onAnnounce(`${d.filename} is ready: ${d.chunkCount} chunk${d.chunkCount === 1 ? "" : "s"} indexed.`);
          if (d.status === 'failed') onAnnounce(`${d.filename} failed to index.`);
        }
        prevStatus.current.set(d.id, d.status);
      }
      setDocs(list);
      onDocsChange(list);
    },
    [onAnnounce, onDocsChange],
  );

  const refresh = useCallback(async () => {
    try {
      const list = await api<DocumentItem[]>('/documents');
      applyDocs(list);
      if (list.some((d) => d.status === 'queued' || d.status === 'processing')) {
        setQueue(await api('/documents/queue/stats'));
      } else {
        setQueue(null);
      }
    } catch (err: any) {
      setError(err.message);
    }
  }, [applyDocs]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Poll while anything is still being ingested by the workers.
  const ingesting = docs.some((d) => d.status === 'queued' || d.status === 'processing');
  useEffect(() => {
    if (!ingesting) return;
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [ingesting, refresh]);

  const patchPending = (key: string, fn: (p: PendingUpload) => PendingUpload | null) =>
    setPending((ps) =>
      ps.flatMap((p) => {
        if (p.key !== key) return [p];
        const next = fn(p);
        return next ? [next] : [];
      }),
    );

  // Small upload queue: at most UPLOAD_CONCURRENCY files in flight.
  const pump = useCallback(() => {
    while (active.current < UPLOAD_CONCURRENCY) {
      const next = pendingRef.current.find((p) => p.state === 'queued');
      if (!next) return;
      active.current++;
      const ctrl = new AbortController();
      next.state = 'uploading'; // mutate the ref copy so the loop does not pick it twice
      patchPending(next.key, (p) => ({ ...p, state: 'uploading', ctrl, progress: 0 }));
      let lastPct = -1;
      uploadFile(
        next.file,
        (f) => {
          const pct = Math.round(f * 100);
          if (pct !== lastPct) {
            lastPct = pct;
            patchPending(next.key, (p) => ({ ...p, progress: f }));
          }
        },
        ctrl.signal,
      )
        .then((doc) => {
          // Swap the optimistic row for the server's document in place.
          patchPending(next.key, () => null);
          prevStatus.current.set(doc.id, doc.status);
          setDocs((ds) => {
            const list = [doc, ...ds.filter((d) => d.id !== doc.id)];
            onDocsChange(list);
            return list;
          });
          onAnnounce(`${doc.filename} uploaded. Indexing started.`);
        })
        .catch((err: any) => {
          if (err?.name === 'AbortError') {
            patchPending(next.key, () => null);
            onAnnounce(`Upload of ${next.file.name} cancelled.`);
          } else {
            patchPending(next.key, (p) => ({ ...p, state: 'error', error: err.message ?? 'Upload failed' }));
            onAnnounce(`Upload of ${next.file.name} failed: ${err.message ?? 'error'}`);
          }
        })
        .finally(() => {
          active.current--;
          // Ensure the queue keeps moving and the server list catches up.
          setTimeout(() => {
            pump();
            if (!pendingRef.current.some((p) => p.state !== 'error')) refresh();
          }, 0);
        });
    }
  }, [onAnnounce, onDocsChange, refresh]);

  useEffect(() => {
    if (pending.some((p) => p.state === 'queued')) pump();
  }, [pending, pump]);

  function addFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setError(null);
    const rows: PendingUpload[] = list.map((file) => {
      const problem = validateFile(file);
      return {
        key: `u${++uploadSeq}`,
        file,
        progress: 0,
        state: problem ? 'error' : 'queued',
        error: problem ?? undefined,
      };
    });
    setPending((ps) => [...rows, ...ps]);
    const ok = rows.filter((r) => r.state === 'queued').length;
    onAnnounce(`${ok} file${ok === 1 ? '' : 's'} queued for upload${ok < rows.length ? `, ${rows.length - ok} rejected` : ''}.`);
    if (input.current) input.current.value = '';
  }

  function retryUpload(key: string) {
    const p = pending.find((x) => x.key === key);
    if (!p) return;
    const problem = validateFile(p.file);
    if (problem) return;
    patchPending(key, (x) => ({ ...x, state: 'queued', error: undefined, progress: 0 }));
  }

  async function remove(doc: DocumentItem) {
    setConfirmDelete(null);
    const request = api(`/documents/${doc.id}`, { method: 'DELETE' });
    // Particle disintegration while the DELETE is in flight (skipped for reduced motion).
    const row = document.querySelector<HTMLElement>(`[data-doc-id="${doc.id}"]`);
    if (row && !prefersReducedMotion()) {
      const { disintegrate } = await import('@/lib/effects/disintegrate');
      await disintegrate(row);
    }
    // Optimistic delete: hide immediately, restore if the server refuses.
    const before = docs;
    applyDocs(docs.filter((d) => d.id !== doc.id));
    const next = new Set(selected);
    next.delete(doc.id);
    onSelectedChange(next);
    try {
      await request;
      onAnnounce(`${doc.filename} deleted.`);
    } catch (e: any) {
      if (row) row.style.visibility = '';
      applyDocs(before);
      setError(`Could not delete ${doc.filename}: ${e.message}`);
    }
  }

  async function reindex(id: string) {
    await api(`/documents/${id}/reindex`, { method: 'POST' }).catch((e) => setError(e.message));
    refresh();
  }

  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectedChange(next);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    addFiles(e.dataTransfer.files);
  }

  const uploading = pending.filter((p) => p.state !== 'error').length;

  return (
    <section className="docs" aria-labelledby="docs-heading">
      <div
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <input
          ref={input}
          id="file-input"
          type="file"
          multiple
          accept={ACCEPTED_EXTENSIONS.join(',')}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => e.target.files && addFiles(e.target.files)}
        />
        <button type="button" className="upload-btn" onClick={() => input.current?.click()} aria-describedby="upload-help">
          {uploading ? `Uploading ${uploading} file${uploading === 1 ? '' : 's'}…` : 'Upload files'}
        </button>
        <span id="upload-help" className="muted small">
          or drop them here · PDF, DOCX, TXT, MD, HTML, CSV, JSON · max {MAX_UPLOAD_MB} MB
        </span>
      </div>

      {error && (
        <div className="error small" role="alert">
          {error}
        </div>
      )}
      {queue && (
        <div className="queue small muted">
          Ingestion queue: {queue.waiting} waiting · {queue.active} active · {queue.workers} worker
          {queue.workers === 1 ? '' : 's'}
        </div>
      )}

      <div className="doc-header">
        <h2 id="docs-heading">Documents ({docs.length})</h2>
        {selected.size > 0 && (
          <button type="button" className="link small" onClick={() => onSelectedChange(new Set())}>
            Clear filter ({selected.size})
          </button>
        )}
      </div>

      <ul className="doc-list" aria-labelledby="docs-heading">
        {pending.map((p) => (
          <li key={p.key} className={`pending genie ${p.state}`} data-testid="pending-upload">
            <div className="doc-row">
              <span className="doc-name" title={p.file.name}>
                {p.file.name}
              </span>
            </div>
            <div className="doc-meta small">
              <span className={`badge ${p.state === 'error' ? 'failed' : 'processing'}`}>
                {p.state === 'error' ? 'upload failed' : p.state === 'queued' ? 'waiting' : 'uploading'}
              </span>
              <span className="muted">
                {formatSize(p.file.size)}
                {p.state === 'uploading' && ` · ${Math.round(p.progress * 100)}%`}
              </span>
              <span className="doc-actions">
                {p.state === 'error' && !validateFile(p.file) && (
                  <button type="button" className="link small" onClick={() => retryUpload(p.key)}>
                    retry<span className="sr-only"> upload of {p.file.name}</span>
                  </button>
                )}
                {p.state === 'uploading' ? (
                  <button type="button" className="link small danger" onClick={() => p.ctrl?.abort()}>
                    cancel<span className="sr-only"> upload of {p.file.name}</span>
                  </button>
                ) : (
                  <button type="button" className="link small" onClick={() => patchPending(p.key, () => null)}>
                    dismiss<span className="sr-only"> {p.file.name}</span>
                  </button>
                )}
              </span>
            </div>
            {p.state !== 'error' && (
              <div
                className="progress"
                role="progressbar"
                aria-label={`Uploading ${p.file.name}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(p.progress * 100)}
              >
                <div style={{ width: `${p.progress * 100}%` }} />
              </div>
            )}
            {p.error && <div className="error small">{p.error}</div>}
          </li>
        ))}

        {docs.length === 0 && pending.length === 0 && <li className="muted small empty">No documents yet.</li>}

        {docs.map((d) => (
          <li
            key={d.id}
            className={selected.has(d.id) ? 'selected' : ''}
            data-testid="document"
            data-status={d.status}
            data-doc-id={d.id}
          >
            <label className="doc-row">
              <input type="checkbox" checked={selected.has(d.id)} onChange={() => toggle(d.id)} disabled={d.status !== 'ready'} />
              <span className="doc-name" title={d.filename}>
                {d.filename}
              </span>
              <span className="sr-only">, limit questions to this document</span>
            </label>
            <div className="doc-meta small">
              <span className={`badge ${d.status}`}>{d.status}</span>
              <span className="muted">
                {formatSize(d.sizeBytes)}
                {d.status === 'ready' && ` · ${d.chunkCount} chunk${d.chunkCount === 1 ? '' : 's'}`}
              </span>
              <span className="doc-actions">
                {(d.status === 'failed' || d.status === 'ready') && (
                  <button type="button" className="link small" onClick={() => reindex(d.id)}>
                    reindex<span className="sr-only"> {d.filename}</span>
                  </button>
                )}
                {confirmDelete === d.id ? (
                  <>
                    <button type="button" className="link small danger" onClick={() => remove(d)} autoFocus>
                      confirm delete<span className="sr-only"> {d.filename}</span>
                    </button>
                    <button type="button" className="link small" onClick={() => setConfirmDelete(null)}>
                      keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="link small danger" onClick={() => setConfirmDelete(d.id)}>
                    delete<span className="sr-only"> {d.filename}</span>
                  </button>
                )}
              </span>
            </div>
            {(d.status === 'processing' || d.status === 'queued') && (
              <div
                className="progress"
                role="progressbar"
                aria-label={`Indexing ${d.filename}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={d.progress}
              >
                <div style={{ width: `${d.progress}%` }} />
              </div>
            )}
            {d.status === 'failed' && d.error && <div className="error small">{d.error}</div>}
          </li>
        ))}
      </ul>
    </section>
  );
}
