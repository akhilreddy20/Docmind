'use client';

import type { QueryMeta } from '@/lib/api';
import type { PipelineStage, StageEvent } from '@/lib/query-stream';

type StepState = 'pending' | 'active' | 'done' | 'skipped';

const STEPS: { id: PipelineStage; label: string }[] = [
  { id: 'cache', label: 'Answer cache' },
  { id: 'embed', label: 'Embed question' },
  { id: 'retrieve', label: 'Hybrid retrieval' },
  { id: 'generate', label: 'Generate' },
];

interface Props {
  stages: StageEvent[];
  meta?: QueryMeta;
  stats?: Record<string, any>;
  status?: string;
}

/**
 * "Agentic build" view of an answer: the RAG pipeline assembles itself step by
 * step as the server reports real progress (SSE `stage` events), then each step
 * shows what it actually did (cache result, sources found, timings, tokens).
 */
export default function Pipeline({ stages, meta, stats, status }: Props) {
  if (!stages.length) return null;
  const reached = new Set(stages.map((s) => s.stage));
  const lastIdx = Math.max(...stages.map((s) => STEPS.findIndex((x) => x.id === s.stage)));
  const finished = status === 'done';
  const cacheHit = meta && meta.cache !== 'miss';
  const live = status === 'streaming' || status === 'reconnecting';

  const state = (i: number): StepState => {
    const id = STEPS[i].id;
    if (cacheHit && (id === 'retrieve' || id === 'generate' || (id === 'embed' && meta?.cache === 'exact'))) return 'skipped';
    if (finished && reached.has(id)) return 'done';
    if (i < lastIdx) return 'done';
    if (i === lastIdx) return live ? 'active' : finished ? 'done' : 'pending';
    return 'pending';
  };

  const detail = (i: number): string => {
    const id = STEPS[i].id;
    const ev = stages.find((s) => s.stage === id);
    if (id === 'cache') {
      if (!meta) return reached.has('embed') || reached.has('retrieve') ? 'miss' : 'looking up…';
      return meta.cache === 'miss' ? 'miss' : meta.cache === 'exact' ? 'exact hit' : `semantic hit ${((meta.similarity ?? 0) * 100).toFixed(0)}%`;
    }
    if (id === 'embed') return ev?.detail ?? '';
    if (id === 'retrieve') {
      if (!meta || meta.cache !== 'miss') return ev ? 'BM25 + vector · RRF' : '';
      return `${meta.sources.length} source${meta.sources.length === 1 ? '' : 's'}${meta.retrievalMs !== undefined ? ` · ${meta.retrievalMs} ms` : ''}`;
    }
    if (id === 'generate') {
      if (stats?.generationMs !== undefined) {
        const tok = stats.usage ? stats.usage.promptTokens + stats.usage.completionTokens : null;
        return `${(stats.generationMs / 1000).toFixed(1)} s${tok ? ` · ${tok} tok` : ''}`;
      }
      return ev?.detail ?? '';
    }
    return '';
  };

  const states = STEPS.map((_, i) => state(i));
  const progress = states.filter((s) => s === 'done' || s === 'skipped').length / STEPS.length;

  return (
    <ol className={`pipeline ${finished ? 'compact' : ''}`} aria-label="How this answer was built" data-testid="pipeline">
      <span className="pipeline-rail" aria-hidden="true">
        <span style={{ transform: `scaleX(${progress})` }} />
      </span>
      {STEPS.map((s, i) => (
        <li key={s.id} className={`step ${states[i]}`} data-step={s.id} data-state={states[i]}>
          <span className="step-dot" aria-hidden="true" />
          <span className="step-text">
            <span className="step-label">{s.label}</span>
            <span className="step-detail">{states[i] === 'skipped' ? 'skipped (cached)' : detail(i)}</span>
          </span>
          <span className="sr-only">, {states[i]}</span>
        </li>
      ))}
    </ol>
  );
}
