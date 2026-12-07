'use client';

export class ApiClientError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  if (!res.ok) {
    throw new ApiClientError(
      res.status,
      data.error?.code ?? 'request_failed',
      data.error?.message ?? `Request failed (${res.status})`,
    );
  }
  return data as T;
}

/*
 * Workspace reads go through a small in-memory cache so moving between pages
 * shows the last known data at once while a fresh copy loads behind it.
 * Any write clears the whole cache: data is small and one stale screen after
 * a change would be worse than one extra request.
 */
const cache = new Map<string, { data: unknown; at: number }>();
const inflight = new Map<string, Promise<unknown>>();
let generation = 0;

export function clearApiCache(): void {
  generation++;
  cache.clear();
  inflight.clear();
}

/** The cached response for a GET, if any, without making a request. */
export function peekApi<T>(url: string): T | undefined {
  return cache.get(url)?.data as T | undefined;
}

/**
 * GET with caching. A response younger than `maxAgeMs` is reused, and
 * concurrent calls for the same URL share one request.
 */
export function apiGet<T>(url: string, maxAgeMs = 2_000): Promise<T> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < maxAgeMs) return Promise.resolve(hit.data as T);
  const pending = inflight.get(url);
  if (pending) return pending as Promise<T>;

  const gen = generation;
  const p = request<T>(url).then(
    (data) => {
      if (gen === generation) cache.set(url, { data, at: Date.now() });
      return data;
    },
  );
  const tracked = p.finally(() => {
    if (inflight.get(url) === tracked) inflight.delete(url);
  });
  inflight.set(url, tracked);
  return tracked;
}

/** Warm the cache for a page the user is about to open. Errors are ignored. */
export function prefetchApi(urls: string[], maxAgeMs = 10_000): void {
  for (const url of urls) void apiGet(url, maxAgeMs).catch(() => {});
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method === 'GET') return request<T>(url, init);
  try {
    return await request<T>(url, init);
  } finally {
    clearApiCache();
  }
}
