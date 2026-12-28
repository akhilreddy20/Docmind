export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
export const MAX_UPLOAD_MB = Number(process.env.NEXT_PUBLIC_MAX_UPLOAD_MB ?? 25);
export const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md', '.markdown', '.csv', '.json', '.html', '.htm'];

const TOKEN_KEY = 'documind.token';
const USER_KEY = 'documind.user';

export interface User {
  id: string;
  email: string;
}

export interface DocumentItem {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: 'queued' | 'processing' | 'ready' | 'failed';
  progress: number;
  error: string | null;
  chunkCount: number;
  createdAt: string;
}

export interface Source {
  index: number;
  documentId: string;
  filename: string;
  chunkIndex: number;
  snippet: string;
}

export interface RetrievalDebug {
  index?: number;
  vectorRank: number | null;
  keywordRank: number | null;
  similarity: number | null;
  bm25: number | null;
}

export interface QueryMeta {
  cache: 'exact' | 'semantic' | 'miss';
  similarity?: number;
  sources: Source[];
  retrieval?: RetrievalDebug[];
  retrievalMs?: number;
}

export interface Usage {
  llmTokens: { remaining: number; capacity: number; refillPerSec: number };
  requests: { remaining: number; capacity: number; refillPerSec: number };
  semanticCacheMode: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterSeconds?: number | null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const session = {
  get token() {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  get user(): User | null {
    try {
      const raw = localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },
  save(token: string, user: User) {
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    } catch {
      /* storage unavailable: session lasts for this tab only */
    }
  },
  clear() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } catch {
      /* ignore */
    }
  },
};

export function handleUnauthorized(status: number) {
  if (status === 401 && session.token) {
    session.clear();
    window.dispatchEvent(new Event('documind:logout'));
  }
}

export function errorFromBody(status: number, body: any, fallback: string): ApiError {
  const msg = Array.isArray(body?.message) ? body.message.join(', ') : body?.message ?? fallback;
  return new ApiError(status, msg, body?.retryAfterSeconds);
}

export async function toError(res: Response): Promise<ApiError> {
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON */
  }
  return errorFromBody(res.status, body, res.statusText || `HTTP ${res.status}`);
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = session.token;
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const res = await fetch(`${API_URL}${path}`, { ...init, headers });
  handleUnauthorized(res.status);
  if (!res.ok) throw await toError(res);
  return res.json();
}

/** Client-side validation so obviously bad files fail instantly instead of after an upload. */
export function validateFile(file: File): string | null {
  const dot = file.name.lastIndexOf('.');
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : '';
  if (!ACCEPTED_EXTENSIONS.includes(ext)) return `Unsupported file type${ext ? ` "${ext}"` : ''}`;
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return `File is larger than ${MAX_UPLOAD_MB} MB`;
  if (file.size === 0) return 'File is empty';
  return null;
}

/**
 * Upload one file with byte-level progress. fetch() cannot report upload
 * progress, so this uses XMLHttpRequest. Resolves with the created document.
 */
export function uploadFile(
  file: File,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<DocumentItem> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Upload cancelled', 'AbortError'));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_URL}/documents`);
    const token = session.token;
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      handleUnauthorized(xhr.status);
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1);
        resolve((xhr.response as DocumentItem[])[0]);
      } else {
        reject(errorFromBody(xhr.status, xhr.response, `Upload failed (HTTP ${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'Network error during upload'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    const form = new FormData();
    form.append('files', file);
    xhr.send(form);
  });
}
