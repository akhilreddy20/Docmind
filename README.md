# DocuMind — Production-Grade RAG Knowledge Assistant

[![CI](https://github.com/akhilreddy20/Docmind/actions/workflows/ci.yml/badge.svg)](https://github.com/akhilreddy20/Docmind/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Ask natural-language questions across your own documents (PDF, DOCX, Markdown, TXT, HTML, CSV, JSON) and get streamed, cited answers.

**Stack:** Next.js 15 · NestJS 10 · PostgreSQL 16 + pgvector · Redis (Stack) · BullMQ · OpenAI

**Live demo:** https://documind-web-5vdb.onrender.com — create an account, upload a document (try the files in `samples/`) and ask a question.
<sub>Hosted on Render's free tier (`render.yaml`): the first visit after ~15 minutes idle takes about a minute to wake up. The free tier has no background workers, so the demo runs the ingestion worker inside the API process (`RUN_WORKER_IN_API=true`) and uses Render Key Value, where the semantic cache falls back to its brute-force mode instead of RediSearch.</sub>

**Lighthouse scores** (production build, median of 5 runs; mobile uses Lighthouse's default slow-4G and 4× CPU throttling):

| Page | Device | Performance | Accessibility | Best practices | SEO |
|---|---|---|---|---|---|
| Sign-in | Mobile | **98** | **100** | **100** | **100** |
| Sign-in | Desktop | **100** | **100** | **100** | **100** |
| Workspace (signed in) | Mobile | **98** | **100** | **100** | **100** |
| Workspace (signed in) | Desktop | **100** | **100** | **100** | **100** |

<sub>Sign-in mobile is from Lighthouse CI (Lighthouse 12.6, the same setup as the `lighthouse` CI job). The other rows are from `apps/web/perf/lighthouse.mjs` (Lighthouse 12.8), because the workspace needs a signed-in session. Every CI run re-measures the sign-in page and posts its scores to the job summary. Metric details are under [Performance](#performance).</sub>

![DocuMind workspace: the answer pipeline built from live server stages, and the sources on a 3D cylinder carousel](docs/screenshot.jpg)

<sub>Screenshots taken in offline mock mode (`MOCK_LLM=true`). Above: the answer pipeline (cache → embed → hybrid retrieval → generate) assembled from real server stages, and the sources on a cylinder carousel. Below: the sign-in page with the 3D document flythrough and the liquid cursor reveal settled on the answer.</sub>

![DocuMind sign-in: documents flying through 3D space, a clip-path headline reveal and a liquid cursor reveal of the cited answer](docs/signin.jpg)

```
┌────────────┐   POST /query/stream (SSE)   ┌──────────────────────── NestJS API ───────────────────────┐
│  Next.js   │ ───────────────────────────▶ │ JWT auth → token-bucket limiter → exact cache → embed →   │
│  web app   │ ◀── meta / token / done ──── │ semantic cache → hybrid search (BM25 + vector, RRF) →     │
└─────┬──────┘                              │ LLM stream → cache store                                  │
      │ upload                              └──────┬───────────────────────────┬────────────────────────┘
      ▼                                            │ enqueue job               │ SQL
┌─────────────┐      BullMQ queue (Redis)    ┌─────▼────────────┐       ┌──────▼───────────────────────┐
│ POST        │ ───────────────────────────▶ │ Worker replica 1 │──────▶│ Postgres + pgvector          │
│ /documents  │                              │ Worker replica 2 │ parse │  chunks: HNSW (cosine) index │
└─────────────┘                              │ Worker replica N │ chunk │          GIN tsvector index  │
                                             └──────────────────┘ embed └──────────────────────────────┘
```

## Features → where they live

| Capability | Implementation |
|---|---|
| **Async ingestion pipeline** | `POST /documents` stores the bytes in Postgres and enqueues a BullMQ job, then returns immediately. Parsing, chunking and embedding happen in a separate worker process (`src/worker.main.ts`, `src/ingestion/ingestion.processor.ts`). The API's event loop never parses a PDF. |
| **Horizontal worker scaling** | Workers are stateless. File bytes live in Postgres (`document_files`), not on local disk, so any replica on any host can take any job. Run `docker compose up --scale worker=N`. Throughput grows with replicas × `WORKER_CONCURRENCY`, and per-document latency stays the same. A BullMQ limiter caps the global embedding call rate across all replicas. Jobs retry with exponential backoff and are idempotent: chunks are deleted and re-inserted in one transaction. |
| **Chunking** | Sentence-aware recursive packing with a sliding token overlap (`src/ingestion/chunker.ts`). |
| **Hybrid search** | `src/search/hybrid-search.service.ts` runs two retrievers in parallel: (1) **vector** ANN through the pgvector HNSW index (cosine distance), and (2) **Okapi BM25** computed in SQL. Candidates come from the GIN tsvector index. TF comes from tsvector positions, DF is counted per query term, and length normalisation uses the stored per-chunk term count against the corpus average. The two result lists are merged with **Reciprocal Rank Fusion** (`src/search/rrf.ts`), so exact identifiers like `ERR-5003` or `INV-2024-0042` rank highly even when embeddings miss them. |
| **Redis caching** | `src/cache/query-cache.service.ts`. **Exact tier:** key = SHA-256 of the normalised question. **Semantic tier:** the question embedding is stored with the answer. A new question above `SEMANTIC_CACHE_THRESHOLD` cosine similarity reuses the cached answer. On Redis Stack this uses a **RediSearch HNSW vector index** (KNN-1 pre-filtered by user, scope and corpus version). On plain Redis it falls back to a bounded brute-force scan. Query embeddings are cached too, so a repeated question makes no embedding call. |
| **Cache invalidation** | Every cache key includes a per-user **corpus version** (`corpus:ver:{user}`). The version is bumped when a document finishes indexing or is deleted, which instantly invalidates stale answers without any key scanning. |
| **Token-bucket rate limiter** | `src/rate-limit/token-bucket.service.ts`: an atomic Lua script that uses Redis server `TIME`, so all API replicas share one bucket and one clock. There are two buckets per user. **Requests** applies to every query. **LLM tokens** reserves the worst case (prompt + `MAX_ANSWER_TOKENS`) before calling the LLM, then refunds the unused part based on the real usage OpenAI reports. Cache hits spend no LLM tokens. A denied request returns HTTP 429 with a `Retry-After` header. |
| **Streaming via SSE** | `POST /query/stream` returns `text/event-stream` with these events: `meta` (sources, cache status, retrieval scores), `token`, `done` (timings, usage) and `error`. Headers are sent lazily, so a validation or rate-limit failure still returns a real HTTP status. Proxy buffering is disabled, heartbeats run every 15 s, and the upstream OpenAI request is aborted when the client disconnects. Partial (aborted) answers are never cached. |

## Frontend

The Next.js app (`apps/web`) is built to stay usable on bad networks, with long conversations, and without a mouse.

| Capability | How |
|---|---|
| **Resilient streaming** | `lib/query-stream.ts` wraps `POST /query/stream`. **Cancel:** the Stop button or <kbd>Esc</kbd> aborts the request; the partial answer is kept and can be retried. **Dropped connections:** a stream that ends without a `done` event, a network error, a 5xx, or a stall (no bytes for 30 s, although the server sends a heartbeat every 15 s) is retried automatically, up to 2 times with exponential backoff and jitter. Partial text from the failed attempt is discarded. **Offline:** the retry waits for the browser's `online` event. **Rate limits (429):** never auto-retried; the Retry button counts down the server's `Retry-After`. Retrying is safe because a query is read-only, and a finished answer comes back from the Redis cache. |
| **Incremental SSE parsing** | `lib/sse.ts` parses `text/event-stream` across arbitrary chunk boundaries, including a `\r\n` split between two chunks. Streamed tokens are batched into one React update per animation frame. |
| **Virtualized history** | `@tanstack/react-virtual` with measured, variable-height rows. With 2,000 messages only about 18 are in the DOM (176 elements on the whole page). The view sticks to the bottom while an answer streams, unless you scroll up, and a "Jump to latest" button appears when you do. |
| **Optimistic uploads** | Files appear in the list immediately. They are checked client-side (type, size) and uploaded with `XMLHttpRequest`, three at a time, with byte-level progress bars. Each upload can be cancelled; failures can be retried or dismissed. The temporary row is replaced in place by the server's document, which then shows the worker's indexing progress. Deletes are optimistic too, and roll back if the server refuses. |
| **Accessibility** | Landmarks and headings, a skip link, and visible focus rings. The conversation is an ARIA `feed`: each message is an `article` with `aria-posinset` / `aria-setsize`, which stays correct even though most messages are virtualized away. <kbd>Page Up</kbd> / <kbd>Page Down</kbd> move between messages, <kbd>Ctrl</kbd>+<kbd>End</kbd> returns to the question box and <kbd>Esc</kbd> stops an answer. Screen readers hear polite announcements ("Answer ready. 3 sources", "error-codes.txt is ready") rather than every streamed token, and errors use `role="alert"`. Progress bars expose their values. All text meets WCAG AA contrast, and animations are disabled under `prefers-reduced-motion`. axe-core runs in the E2E suite. |
| **Interface effects** | Each effect is tied to something the product actually does, and all of them switch to a static UI under `prefers-reduced-motion`. See [Interface effects](#interface-effects). |
| **Code splitting** | The chat workspace (markdown renderer, virtualizer) is loaded with `next/dynamic`, so the sign-in page ships 106 kB of first-load JS instead of 160 kB. A static shell is prerendered, so the first paint is never blank. |

## Interface effects

The effects are there to explain the product, not to decorate it. Each one is mapped to a real event, is cheap, and turns off under `prefers-reduced-motion`. They are kept short so they never slow anyone down: every one-shot effect finishes in under 0.5 s, and none of them blocks input.

| Effect | Where | What it shows | Cost |
|---|---|---|---|
| **3D page flythrough** | Sign-in hero | Your documents streaming past: the corpus DocuMind searches | CSS `transform`/`opacity` keyframes only, so it runs on the compositor with no main-thread work |
| **Clip-path reveal** | Sign-in headline, the answer pipeline's steps | Text wipes in as it becomes true | One-shot CSS: 0.5 s headline, 0.25 s per pipeline step |
| **Liquid cursor reveal** | Sign-in hero | A document shown "unread"; a trail of three lagging blobs reveals the highlighted, cited answer underneath. Until you move the mouse, it wanders for 2 s, then settles on the answer and swells to cover it | One rAF loop writing six CSS variables. It stops when idle, off-screen or in a background tab, and is skipped on touch screens |
| **3D product flip** | Sign-in card | "Sign in" ⇄ "Create account" flips like a card, with a sheen sweep. Focus lands in the email field afterwards | CSS keyframes, 0.34 s total |
| **Hyperspace tunnel** | After sign-in | A 380 ms jump to light speed that hides the download of the workspace code (fetched in parallel) | Canvas 2D, about 320 streaks, removed when done |
| **Agentic build** | Every answer | The RAG pipeline assembles itself from real SSE `stage` events: answer cache → embed question → hybrid retrieval → generate. Each step then reports what it did: cache miss/hit, model, "3 sources · 14 ms", "2.9 s · 953 tok". On a cache hit the skipped steps say so | React state from events the server already sends |
| **Cylinder carousel + click momentum** | Sources (3 or more) | Source cards on an arc of a 3D cylinder. Flick to spin: it coasts with friction, snaps to a card and rubber-bands at the ends. Click a card to bring it forward; ← → Home End and buttons work too. "List view" is always available | Transforms only; the loop runs only while it moves. Screen readers get a carousel/slide structure and a live "Source 2 of 3" |
| **Genie** | New uploads | The file pours out of the upload button into the list | CSS keyframes (`transform` + `clip-path`), 0.3 s |
| **Particle disintegration** | Deleting a document | The row turns to dust while the DELETE request is in flight. Its text is drawn with its own fonts onto a canvas, sampled into particles and blown away | About 1–2k particles for 420 ms, no html2canvas, loaded on first delete |

Cost was measured on the production build:

- **Sign-in page:** still 100 on every Lighthouse category on mobile and desktop. The hero only shows at 960 px and wider, so phones don't download or animate it.
- **Animated hero:** while it runs, the main thread has 0 long tasks. The 95th-percentile frame time is 16.8 ms (60 fps), or 33 ms with the CPU throttled 4×.
- **JavaScript:** the sign-in page's first-load JS went from 106 kB to 108 kB. The hyperspace and particle code load only when they are first used.

## Quick start (Docker)

```bash
cp .env.example .env        # add OPENAI_API_KEY (or set MOCK_LLM=true for offline mode)
docker compose up --build   # web :3000, api :4000, 2 workers
docker compose up --build --scale worker=6   # more ingestion throughput
```

Open http://localhost:3000, create an account, drop in some files (try `samples/`), and ask a question.

`./scripts/smoke-test.sh` runs the whole flow from the command line: register, upload, wait for workers, ask, and confirm the repeat question is a cache hit.

## Local development

```bash
npm run infra:up            # Postgres (pgvector) + Redis Stack via docker-compose.dev.yml
cd apps/api && npm ci && cp ../../.env.example .env
npm run dev                 # API on :4000 (runs migrations on boot)
npm run dev:worker          # in another terminal; start as many as you like
cd ../web && npm ci && npm run dev   # http://localhost:3000
```

**Using a hosted Postgres (e.g. Supabase):** enable the `vector` extension, then use the connection *pooler* URL (Session mode) and append `?sslmode=require`. The direct `db.<ref>.supabase.co` host is IPv6-only on many plans and often fails from home networks.

**Offline mode:** `MOCK_LLM=true` swaps OpenAI for deterministic hashed bag-of-words embeddings and an extractive "answer". The whole pipeline (ingestion, hybrid search, both cache tiers, rate limiting, SSE) runs with no API key, which is handy for CI and demos.

## Performance

Measured on the production build (`next build && next start`), with the API on the same machine in mock-LLM mode. All values are medians of 5 runs. The scripts are in `apps/web/perf/`.

**Lighthouse 12** (mobile = simulated Moto G Power with slow 4G and 4× CPU slowdown; desktop = Lighthouse's desktop preset):

| Page | Form factor | Performance | Accessibility | Best practices | SEO | FCP | LCP | TBT | CLS |
|---|---|---|---|---|---|---|---|---|---|
| Sign-in (animated hero hidden below 960 px) | mobile | 100 | 100 | 100 | 100 | 0.7 s | 0.9 s | 88 ms | 0 |
| Sign-in (with flythrough + liquid reveal) | desktop | 100 | 100 | 100 | 100 | 0.2 s | 0.2 s | 0 ms | 0 |
| Workspace (signed in, 3 documents) | mobile | 98 | 100 | 100 | 100 | 0.6 s | 1.6 s | 145 ms | 0 |
| Workspace (signed in, 3 documents) | desktop | 100 | 100 | 100 | 100 | 0.2 s | 0.4 s | 0 ms | 0.001 |

**Core Web Vitals in a real session** (`perf/web-vitals.mjs`): load the workspace, type and send 3 questions (streamed answers), wheel-scroll the history, and open the sources. Metrics come from Next's `useReportWebVitals` (the `web-vitals` library), with the CPU throttled 4× and a 1280×800 viewport:

| Session | LCP | INP | CLS | FCP | TTFB | Elements in DOM | Longest task |
|---|---|---|---|---|---|---|---|
| Fresh conversation | 0.88 s | 48 ms | 0.001 | 0.15 s | 10 ms | 109 | 140 ms |
| 2,000-message history | 1.42 s | 48 ms | 0.043 | 0.15 s | 8 ms | 176 (18 messages) | 132 ms |

All of these are in Google's "good" range (LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1). With virtualization, input latency doesn't change as the history grows: INP is 48 ms with 2,000 messages, the same as with none. The 0.04 CLS in the long-history run comes from loading 2,000 messages into the view at once (estimated row heights being corrected as rows are measured); a normal conversation stays at 0.001.

These numbers are from a fast machine on localhost, so treat them as an upper bound for the free Render demo, which adds network latency and cold starts. The `lighthouse` CI job re-measures the sign-in page on every push and pull request (5 mobile runs). It **fails the build** if the median performance score drops below 90, accessibility below 95 or best practices below 90, or if LCP goes over 2.5 s, TBT over 300 ms or CLS over 0.1. The scores appear in the job summary and as an annotation on the PR.

## API

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/register`, `/auth/login` | `{email, password}` → `{accessToken, user}` |
| GET | `/auth/me` | |
| POST | `/documents` | multipart, field `files` (up to 20, `MAX_UPLOAD_MB` each) → 201 with `status: queued` |
| GET | `/documents` | status, progress, chunk count |
| GET | `/documents/:id` · `/documents/:id/chunks` | |
| POST | `/documents/:id/reindex` | re-runs ingestion (idempotent) |
| DELETE | `/documents/:id` | cascades chunks and invalidates the cache |
| GET | `/documents/queue/stats` | waiting / active / failed jobs and live worker count |
| POST | `/query/stream` | `{question, documentIds?}` → SSE |
| GET | `/query/usage` | remaining rate-limit budget |
| GET | `/health` | DB and Redis status |

```bash
curl -N -X POST localhost:4000/query/stream -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"question":"What does ERR-5003 mean?"}'
# event: stage
# data: {"stage":"cache","atMs":1}          (then embed, retrieve, generate as each starts)
# event: meta
# data: {"cache":"miss","sources":[...],"retrievalMs":12,"retrieval":[{"vectorRank":1,"keywordRank":1,...}]}
# event: token
# data: "ERR-5003 is an upstream "
# event: done
# data: {"cache":"miss","retrievalMs":12,"generationMs":840,"usage":{...}}
```

## Data model

```sql
documents(id, user_id, filename, status queued|processing|ready|failed, progress, chunk_count, ...)
document_files(document_id, data bytea)        -- shared storage for stateless workers
chunks(id, document_id, user_id, chunk_index, content, token_len,
       tsv tsvector GENERATED (to_tsvector('english', content)),   -- GIN index → BM25
       embedding vector(1536))                                     -- HNSW cosine index
```

Migrations live in `apps/api/src/db/migrations`. They run automatically on boot, and a Postgres advisory lock makes that safe when many replicas start at once.

## Configuration

All settings come from environment variables (see `.env.example` and `apps/api/src/config.ts`). The most important ones:

| Var | Default | Purpose |
|---|---|---|
| `OPENAI_API_KEY` | – | required unless `MOCK_LLM=true` |
| `CHAT_MODEL` / `EMBEDDING_MODEL` / `EMBEDDING_DIM` | gpt-4o-mini / text-embedding-3-small / 1536 | changing the dimension requires a fresh DB |
| `WORKER_CONCURRENCY` | 4 | jobs in parallel per worker replica |
| `CHUNK_TOKENS` / `CHUNK_OVERLAP_TOKENS` | 450 / 60 | |
| `RETRIEVAL_TOP_K` / `RETRIEVAL_CANDIDATE_K` | 6 / 30 | final context size / per-retriever candidates |
| `HYBRID_VECTOR_WEIGHT` / `HYBRID_KEYWORD_WEIGHT` | 1 / 1 | RRF weights |
| `SEMANTIC_CACHE_THRESHOLD` | 0.92 | cosine similarity needed for a semantic hit |
| `RATE_LIMIT_LLM_CAPACITY` / `_REFILL_PER_SEC` | 20000 / 50 | per-user LLM token bucket |
| `RATE_LIMIT_REQ_CAPACITY` / `_REFILL_PER_SEC` | 30 / 0.5 | per-user request bucket |
| `MOCK_STREAM_DELAY_MS` | 5 | per-token delay of the offline mock stream (E2E sets 40 to test cancel mid-answer) |
| `NEXT_PUBLIC_API_URL` (web, build time) | http://localhost:4000 | API base URL |
| `NEXT_PUBLIC_MAX_UPLOAD_MB` (web) | 25 | client-side upload size check; keep in sync with `MAX_UPLOAD_MB` |
| `NEXT_PUBLIC_E2E_HOOKS` (web) | unset | `1` exposes `window.__documind.seedMessages(n)` for tests; leave unset in production |
| `NEXT_PUBLIC_VITALS_DEBUG` (web) | unset | `1` logs Core Web Vitals to the console |

## Tests

```bash
cd apps/api && npm test
```

There are unit tests for the chunker, RRF fusion and the vector/cache helpers. There are also integration tests for the token bucket against a real Redis: burst capacity, refunds, and atomicity under 50 concurrent requests. These are skipped when Redis is unavailable.

**Web end-to-end (Playwright):** start the API and worker with `MOCK_LLM=true MOCK_STREAM_DELAY_MS=40`, then:

```bash
cd apps/web
NEXT_PUBLIC_E2E_HOOKS=1 npm run build
npx playwright install chromium
npm run test:e2e
```

There are 27 tests in `apps/web/e2e/`:

- **Auth:** registering, signing out and back in, and the accessible error shown for a wrong password.
- **Uploads:** the optimistic row with progress, instant rejection of an unsupported file, retrying a failed upload, and the optimistic delete with confirmation.
- **Streaming:** sources and the exact-cache repeat; cancelling with Esc or the Stop button, then retrying; an automatic retry after the connection drops mid-stream; backoff on 503s; giving up after repeated failures and offering a manual retry; a 429 waiting for Retry-After; and offline → online recovery.
- **Virtualization:** 2,000 messages with fewer than 60 in the DOM, plus scrolling, "Jump to latest", and Page Up/Down and Ctrl+End navigation.
- **Accessibility:** axe (WCAG 2.1 AA) on the sign-in page and the workspace, and a keyboard-only flow from the skip link through upload, ask and reading the answer.
- **Effects:** the pipeline is built from real server stages and shows skipped steps on a cache hit. The sources cylinder works with the keyboard, the buttons and a drag flick, and falls back to a list view; axe runs on it too. Deleting a row produces particles and cleans them up. Under reduced motion every effect turns into the static UI.
- **SSE parser:** unit tests for arbitrary chunk splits and CRLF.

Failures that involve the network are simulated with `page.route`, so they are deterministic.

CI (`.github/workflows/ci.yml`) runs on every push:

| Job | What it proves |
|---|---|
| API build + unit tests | type check, build, unit + Redis integration tests |
| Web typecheck + build | the Next.js app compiles |
| End-to-end smoke (mock LLM) | real Postgres/pgvector + Redis: upload → worker ingestion → hybrid search → SSE → exact cache hit |
| Semantic cache on Redis Stack | the RediSearch HNSW path: `semanticCacheMode` is `redisearch` and a paraphrased question is a semantic cache hit |
| Live OpenAI smoke | the same flow against the real OpenAI API. Runs only when the `OPENAI_API_KEY` repository secret is set |
| Web E2E (Playwright, axe) | the 27 browser tests above, against real Postgres + Redis + API + worker |
| Lighthouse budgets | Lighthouse CI on the production build (5 runs, median). A drop in the performance, accessibility or best-practices score, or LCP / TBT / CLS over budget, fails the build. Scores are posted to the job summary |
| Docker images build | both Dockerfiles build |

## Project layout

```
apps/api/src
  main.ts / worker.main.ts      two entrypoints, one codebase and image
  auth/                         JWT register/login + guard
  documents/                    upload, list, delete, reindex
  ingestion/                    BullMQ producer, worker processor, parser, chunker
  search/                       hybrid BM25 + pgvector search, RRF
  cache/                        exact + semantic Redis cache
  rate-limit/                   Redis Lua token bucket
  query/                        RAG orchestration + SSE controller
  llm/                          OpenAI wrapper + offline mock
apps/web
  components/                   Workspace, DocumentPanel (optimistic uploads), Chat (virtualized ARIA feed),
                                Pipeline (agentic build), SourceRing (cylinder carousel), auth/ (flythrough, liquid reveal)
  lib/effects/                  hyperspace tunnel, particle disintegration (lazy-loaded)
  lib/query-stream.ts           resilient SSE streaming: cancel, retries, stall + offline handling
  lib/sse.ts                    incremental SSE parser
  e2e/                          Playwright + axe tests
  perf/                         Lighthouse and Core Web Vitals scripts
samples/                        example documents
```

## License

[MIT](LICENSE)
