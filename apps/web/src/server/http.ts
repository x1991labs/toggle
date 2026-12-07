import { z } from 'zod';
import { withRequestScope } from './db.ts';
import { config } from './env.ts';
import { HttpError, badRequest, tooLarge } from './errors.ts';

const BASE_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export function json(data: unknown, status = 200, headers: Record<string, string> | Headers = {}): Response {
  const h = new Headers(BASE_HEADERS);
  new Headers(headers).forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') h.append(key, value);
    else h.set(key, value);
  });
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    return json({ error: { code: err.code, message: err.message, ...err.extra } }, err.status, err.headers);
  }
  if ((err as { code?: unknown } | null)?.code === '23505') {
    return json({ error: { code: 'conflict', message: 'That already exists' } }, 409);
  }
  console.error('[toggle] unhandled error:', describeError(err));
  return json({ error: { code: 'internal', message: 'Internal server error' } }, 500);
}

export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown';
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
    const frames = (err.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 8);
    return [`database error ${code}`, ...frames].join('\n');
  }
  return err.stack ?? err.message;
}

export async function readBody(req: Request, maxBytes: number): Promise<Buffer> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function parseJsonBuffer(buf: Buffer): unknown {
  if (buf.length === 0) throw badRequest('Request body must be JSON');
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw badRequest('Request body is not valid JSON');
  }
}

export async function readJson(req: Request, maxBytes = config.limits.jsonBodyBytes): Promise<unknown> {
  return parseJsonBuffer(await readBody(req, maxBytes));
}

export async function readOptionalJson(req: Request): Promise<unknown> {
  const buf = await readBody(req, config.limits.jsonBodyBytes);
  return buf.length === 0 ? {} : parseJsonBuffer(buf);
}

export function parse<T>(schema: z.ZodType<T>, value: unknown, what = 'Invalid request'): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message.slice(0, 200),
  }));
  const first = issues[0];
  throw badRequest(first ? `${what}: ${first.path ? `${first.path}: ` : ''}${first.message}` : what, { issues });
}

export function clientIp(req: Request): string | null {
  const hops = config.trustedProxyHops;
  if (hops <= 0) return null;
  // Behind Cloudflare this header is set by the edge and cannot be supplied by the client.
  const cf = req.headers.get('cf-connecting-ip')?.trim();
  if (cf) return cf.slice(0, 64);
  const parts = (req.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const ip = parts[parts.length - hops] ?? parts[0];
  return ip ? ip.slice(0, 64) : null;
}

export function assertSameOrigin(req: Request): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  const fail = () => new HttpError(403, 'csrf_failed', 'Cross-site request rejected');
  const origin = req.headers.get('origin');
  if (origin === null) {
    if (req.headers.get('sec-fetch-site') === 'same-origin') return;
    // No cookie and no token: a script that forgot its credentials, not a cross-site attack.
    if (!req.headers.get('cookie')) {
      throw new HttpError(
        401,
        'unauthorized',
        'Sign in, or send an API token: Authorization: Bearer tgl_pat_... See https://toggle.x1991labs.com/docs/api-tokens',
      );
    }
    throw fail();
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw fail();
  }
  const appUrl = config.appUrl;
  if (appUrl && parsed.origin === appUrl) return;
  const host = req.headers.get('host') ?? safeHost(req.url);
  if (host && parsed.host.toLowerCase() === host.toLowerCase()) return;
  throw fail();
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function bearer(req: Request): string | null {
  const header = req.headers.get('authorization');
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
  return match?.[1] ?? null;
}

/**
 * The management API token on a request (`Authorization: Bearer tgl_pat_...`
 * or `tgl_svc_...`), if any. Such requests are authenticated by the token
 * alone, never by cookies.
 */
export function apiTokenFromRequest(req: Request): string | null {
  const token = bearer(req);
  return token && (token.startsWith('tgl_pat_') || token.startsWith('tgl_svc_')) ? token : null;
}

export function appOrigin(req: Request): string {
  if (config.appUrl) return config.appUrl;
  const url = new URL(req.url);
  const host = req.headers.get('host');
  return host ? `${url.protocol}//${host}` : url.origin;
}

export interface RouteOptions {
  csrf?: boolean;
  /** Allow cross-origin calls from any site (SDK endpoints called from browsers). */
  cors?: boolean;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, X-Toggle-Key, Content-Type, If-None-Match, Last-Event-ID',
  'Access-Control-Expose-Headers':
    'ETag, Retry-After, X-Toggle-Signature, X-Toggle-Key-Id, X-Toggle-Ruleset-Version, X-Toggle-Quota-Warning',
  'Access-Control-Max-Age': '86400',
};

function withCors(res: Response): Response {
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  return res;
}

/** Answers a CORS preflight for SDK endpoints. */
export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

type Handler<P> = (req: Request, params: P) => Promise<unknown> | unknown;

function checkParams(params: unknown): void {
  for (const value of Object.values((params ?? {}) as Record<string, unknown>)) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 128 || value.includes('\u0000')) {
      throw new HttpError(404, 'not_found', 'Not found');
    }
  }
}

export function route<P = Record<string, never>>(handler: Handler<P>, options: RouteOptions = {}) {
  return (req: Request, context: { params: Promise<P> }): Promise<Response> =>
    withRequestScope(async () => {
      try {
        // Token requests are not cookie-authenticated, so there is no ambient
        // credential for another site to ride on; cookie requests keep the check.
        if (options.csrf !== false && !apiTokenFromRequest(req)) assertSameOrigin(req);
        const params = await context.params;
        checkParams(params);
        const result = await handler(req, params);
        let res: Response;
        if (result instanceof Response) {
          if (!result.headers.has('Cache-Control')) result.headers.set('Cache-Control', 'no-store');
          res = result;
        } else {
          res = json(result ?? { ok: true });
        }
        return options.cors ? withCors(res) : res;
      } catch (err) {
        const res = errorResponse(err);
        return options.cors ? withCors(res) : res;
      }
    });
}
