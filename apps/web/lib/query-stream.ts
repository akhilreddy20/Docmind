import { API_URL, ApiError, QueryMeta, errorFromBody, handleUnauthorized, session, toError } from './api';
import { SseParser } from './sse';

export type PipelineStage = 'cache' | 'embed' | 'retrieve' | 'generate';

export interface StageEvent {
  stage: PipelineStage;
  atMs: number;
  detail?: string;
}

export interface StreamHandlers {
  /** Server-reported pipeline progress (cache lookup, embedding, retrieval, generation). */
  onStage?(e: StageEvent): void;
  onMeta(meta: QueryMeta): void;
  onToken(text: string): void;
  onDone(stats: Record<string, any>): void;
  /**
   * A retry is about to start. Partial output from the failed attempt must be
   * discarded: the server streams a fresh answer (or replays it from cache).
   */
  onRetry?(info: { attempt: number; maxAttempts: number; reason: string; delayMs: number }): void;
  /** The browser is offline; the retry will wait for the connection to come back. */
  onWaitingForNetwork?(): void;
}

export type StreamOutcome =
  | { kind: 'done' }
  | { kind: 'aborted' }
  | { kind: 'error'; error: ApiError; retryable: boolean };

export interface StreamOptions {
  signal: AbortSignal;
  /** Automatic retries after the first attempt. */
  maxRetries?: number;
  /** Abort an attempt that receives no bytes for this long. The server sends a heartbeat every 15 s. */
  stallTimeoutMs?: number;
  baseDelayMs?: number;
  fetchImpl?: typeof fetch;
}

/** Thrown inside an attempt to classify why it ended. */
class AttemptError extends Error {
  constructor(
    public reason: string,
    public retryable: boolean,
    public apiError?: ApiError,
  ) {
    super(reason);
  }
}

/**
 * POST /query/stream with resilience:
 *  - cancel: the caller's AbortSignal stops the request immediately (outcome "aborted");
 *  - dropped connections: a stream that ends without a `done` event, a network
 *    error, a stall (no bytes, not even heartbeats) or a 5xx is retried
 *    automatically with exponential backoff + jitter, waiting for `online` if the
 *    browser is offline;
 *  - non-retryable failures (4xx, rate limits) are returned to the UI, which
 *    offers a manual retry (after Retry-After for 429s).
 * Retrying is safe because a query is read-only; a completed answer is served
 * from the server's cache, so a retry after a late drop costs no LLM tokens.
 */
export async function streamQuery(
  question: string,
  documentIds: string[] | undefined,
  h: StreamHandlers,
  opts: StreamOptions,
): Promise<StreamOutcome> {
  const maxRetries = opts.maxRetries ?? 2;
  const stallTimeoutMs = opts.stallTimeoutMs ?? 30_000;
  const baseDelayMs = opts.baseDelayMs ?? 800;
  const doFetch = opts.fetchImpl ?? fetch;
  const maxAttempts = maxRetries + 1;

  for (let attempt = 1; ; attempt++) {
    if (opts.signal.aborted) return { kind: 'aborted' };
    try {
      await runAttempt(question, documentIds, h, opts.signal, stallTimeoutMs, doFetch);
      return { kind: 'done' };
    } catch (err) {
      if (opts.signal.aborted) return { kind: 'aborted' };
      const e =
        err instanceof AttemptError ? err : new AttemptError(networkReason(err), true, new ApiError(0, networkReason(err)));
      const apiError = e.apiError ?? new ApiError(0, e.reason);
      if (!e.retryable || attempt >= maxAttempts) {
        return { kind: 'error', error: apiError, retryable: e.retryable || apiError.status === 429 };
      }
      const delayMs = Math.round(baseDelayMs * 2 ** (attempt - 1) * (0.75 + Math.random() * 0.5));
      h.onRetry?.({ attempt: attempt + 1, maxAttempts, reason: e.reason, delayMs });
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        h.onWaitingForNetwork?.();
        await waitForOnline(opts.signal);
      } else {
        await sleep(delayMs, opts.signal);
      }
    }
  }
}

async function runAttempt(
  question: string,
  documentIds: string[] | undefined,
  h: StreamHandlers,
  userSignal: AbortSignal,
  stallTimeoutMs: number,
  doFetch: typeof fetch,
) {
  const ctrl = new AbortController();
  const onUserAbort = () => ctrl.abort();
  userSignal.addEventListener('abort', onUserAbort, { once: true });
  let stalled = false;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const armStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stalled = true;
      ctrl.abort();
    }, stallTimeoutMs);
  };

  try {
    armStall();
    const res = await doFetch(`${API_URL}/query/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({ question, documentIds: documentIds?.length ? documentIds : undefined }),
      signal: ctrl.signal,
    });

    if (!res.ok || !res.body) {
      handleUnauthorized(res.status);
      const apiError = await toError(res);
      const retryable = res.status >= 500 || res.status === 408;
      throw new AttemptError(`HTTP ${res.status}`, retryable, apiError);
    }

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    const parser = new SseParser();
    let done = false;
    for (;;) {
      const { value, done: eof } = await reader.read();
      if (eof) break;
      armStall(); // any bytes, including ": ping" heartbeats, prove the connection is alive
      for (const ev of parser.push(value)) {
        const payload = JSON.parse(ev.data);
        if (ev.event === 'stage') h.onStage?.(payload);
        else if (ev.event === 'meta') h.onMeta(payload);
        else if (ev.event === 'token') h.onToken(payload);
        else if (ev.event === 'done') {
          done = true;
          h.onDone(payload);
        } else if (ev.event === 'error') {
          const status = payload.statusCode ?? 500;
          throw new AttemptError(`Server error ${status}`, status >= 500, errorFromBody(status, payload, 'Stream error'));
        }
      }
    }
    if (!done) throw new AttemptError('Connection closed before the answer finished', true);
  } catch (err) {
    if (stalled) throw new AttemptError(`No data for ${Math.round(stallTimeoutMs / 1000)}s`, true);
    throw err;
  } finally {
    clearTimeout(stallTimer);
    userSignal.removeEventListener('abort', onUserAbort);
  }
}

function networkReason(err: unknown): string {
  if (err instanceof Error && err.message) return `Network error: ${err.message}`;
  return 'Network error';
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}

function waitForOnline(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      window.removeEventListener('online', done);
      resolve();
    };
    window.addEventListener('online', done);
    signal.addEventListener('abort', done, { once: true });
  });
}
