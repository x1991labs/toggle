import { VERSION } from './version.ts';

/** An error with a message that is safe and useful to show as-is. */
export class ToggleError extends Error {
  readonly code: string;
  readonly exitCode: number;
  constructor(message: string, code = 'error', exitCode = 1) {
    super(message);
    this.name = 'ToggleError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

/** A non-2xx answer from the Toggle API. */
export class ApiError extends ToggleError {
  readonly status: number;
  readonly retryAfter: number | null;
  readonly details: Record<string, unknown>;
  /** False when the body was not a Toggle JSON error, e.g. a 404 page for a route this server lacks. */
  readonly structured: boolean;
  constructor(
    status: number,
    code: string,
    message: string,
    retryAfter: number | null,
    details: Record<string, unknown> = {},
    structured = true,
  ) {
    super(message, code);
    this.name = 'ApiError';
    this.status = status;
    this.retryAfter = retryAfter;
    this.details = details;
    this.structured = structured;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  baseUrl: string;
  token?: string | undefined;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** How many times to wait and retry after a 429 with a short Retry-After. */
  maxRetries?: number;
  userAgent?: string;
}

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Use this bearer instead of the client token (SDK keys), or `false` to send none. */
  bearer?: string | false;
}

const MAX_RETRY_WAIT_SECONDS = 30;

export const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ApiClient {
  readonly baseUrl: string;
  readonly token: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly userAgent: string;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? defaultSleep;
    this.maxRetries = options.maxRetries ?? 2;
    this.userAgent = options.userAgent ?? `toggle-cli/${VERSION} node/${process.versions.node}`;
  }

  get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('GET', path, options);
  }
  post<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('POST', path, { ...options, body });
  }
  put<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('PUT', path, { ...options, body });
  }
  delete<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('DELETE', path, options);
  }

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(options.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    };
    const bearer = options.bearer === undefined ? this.token : options.bearer;
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    let body: string | undefined;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(url.toString(), { method, headers, ...(body !== undefined ? { body } : {}) });
      } catch (err) {
        throw networkError(this.baseUrl, err);
      }
      if (res.status === 429) {
        const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
        if (attempt < this.maxRetries && retryAfter !== null && retryAfter <= MAX_RETRY_WAIT_SECONDS) {
          await this.sleep(Math.max(retryAfter, 1) * 1000);
          continue;
        }
      }
      return this.handle<T>(res);
    }
  }

  private async handle<T>(res: Response): Promise<T> {
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (res.ok) {
      if (text && data === null) {
        throw new ToggleError(`Unexpected response from ${this.baseUrl} (HTTP ${res.status}, not JSON). Check --base-url.`, 'bad_response');
      }
      return data as T;
    }
    const errObj = (data as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    const code = typeof errObj?.code === 'string' ? errObj.code : statusCode(res.status);
    const serverMessage = typeof errObj?.message === 'string' ? errObj.message : '';
    const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
    const { code: _c, message: _m, ...details } = (errObj ?? {}) as Record<string, unknown>;
    return Promise.reject(
      new ApiError(res.status, code, friendlyMessage(res.status, code, serverMessage, retryAfter), retryAfter, details, Boolean(errObj)),
    );
  }
}

function statusCode(status: number): string {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limited';
  return status >= 500 ? 'server_error' : 'http_error';
}

function friendlyMessage(status: number, code: string, message: string, retryAfter: number | null): string {
  const clean = message.replace(/\.$/, '');
  if (status === 401) {
    return `${clean || 'Not signed in'}. Your token is missing, expired or revoked: run "toggle login" or set TOGGLE_TOKEN.`;
  }
  if (status === 403 && code === 'csrf_failed') {
    return 'The server rejected the request as cross-site. It does not accept API tokens on this route yet.';
  }
  if (status === 403) return `Not allowed: ${clean || 'your role cannot do this'}.`;
  if (status === 429) {
    return `Rate limited by Toggle. ${retryAfter !== null ? `Try again in ${retryAfter}s.` : 'Try again shortly.'}`;
  }
  if (status >= 500) return `Toggle had a server error (HTTP ${status}). Try again shortly.`;
  if (clean) return `${clean}.`;
  return `Request failed with HTTP ${status}.`;
}

export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  return null;
}

function networkError(baseUrl: string, err: unknown): ToggleError {
  const cause = (err as { cause?: { code?: string; message?: string } } | null)?.cause;
  const detail = cause?.code || cause?.message || (err instanceof Error ? err.message : String(err));
  return new ToggleError(`Could not reach ${baseUrl} (${detail}). Check your connection or --base-url.`, 'network_error');
}
