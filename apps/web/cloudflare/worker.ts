// @ts-ignore generated at build time by @opennextjs/cloudflare
import handler from '../.open-next/worker.js';
import { buildPostHogProxyHeaders, resolvePostHogUpstream } from '../src/server/posthog-proxy.ts';
import { internalToken, isLoopbackHost } from '../src/server/queue-protocol.ts';
import { withBrowserSafeCaching } from '../src/server/build-skew.ts';

interface Env {
  TOGGLE_APP_URL?: string;
  TOGGLE_SITE_ONLY?: string;
  TOGGLE_LOCAL_PREVIEW?: string;
  TOGGLE_ENVIRONMENT?: string;
  POSTHOG_HOST?: string;
  DD_API_KEY?: string;
  DD_SITE?: string;
  [binding: string]: unknown;
}

interface Context {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

type Fetch = (request: Request, env: Env, ctx: Context) => Promise<Response>;
const app: { fetch: Fetch } = handler;

const POSTHOG_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

async function proxyPostHogIngest(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: POSTHOG_CORS_HEADERS });
  }

  const targetUrl = resolvePostHogUpstream(url.pathname, url.search, env.POSTHOG_HOST);
  const headers = buildPostHogProxyHeaders(request.headers);

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const upstream = await fetch(targetUrl, {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    redirect: 'manual',
  });

  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.delete('content-encoding');
  responseHeaders.delete('content-length');
  responseHeaders.delete('transfer-encoding');
  responseHeaders.set('Access-Control-Allow-Origin', '*');

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

function shouldShipRequestLog(pathname: string, statusCode: number): boolean {
  if (statusCode >= 400) return true;
  if (
    pathname.startsWith('/_next/static/') ||
    pathname.startsWith('/ingest/') ||
    pathname === '/ingest' ||
    pathname === '/icon.svg' ||
    pathname.startsWith('/favicon')
  ) {
    return false;
  }
  return true;
}

async function shipDatadogLog(env: Env, entry: Record<string, unknown>): Promise<void> {
  const apiKey = env.DD_API_KEY?.trim();
  if (!apiKey) return;
  const site = (env.DD_SITE || 'datadoghq.com').trim();
  try {
    await fetch(`https://http-intake.logs.${site}/api/v2/logs`, {
      method: 'POST',
      headers: {
        'DD-API-KEY': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([entry]),
    });
  } catch {
    /* telemetry must never impact worker availability */
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (env.TOGGLE_LOCAL_PREVIEW === '1' && !isLoopbackHost(url.hostname)) {
      return new Response('TOGGLE_LOCAL_PREVIEW is set: this Worker only serves localhost.\n', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    if (pathname === '/ingest' || pathname.startsWith('/ingest/')) {
      return proxyPostHogIngest(request, url, env);
    }

    if (env.TOGGLE_SITE_ONLY === '1') {
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        return Response.json(
          { error: { code: 'not_available', message: 'The hosted service is not open yet.' } },
          { status: 503, headers: { 'cache-control': 'no-store' } },
        );
      }
      if (/^\/(app|sign-in|sign-up)(\/|$)/.test(pathname)) {
        return Response.redirect(new URL('/', request.url).href, 302);
      }
    }

    const startMs = Date.now();
    const cf = (request as Request & { cf?: { colo?: string; country?: string } }).cf;
    const cfRay = request.headers.get('cf-ray') ?? undefined;
    const ddEnv = env.TOGGLE_ENVIRONMENT || 'production';

    try {
      const response = withBrowserSafeCaching(pathname, await app.fetch(request, env, ctx));
      const durationMs = Date.now() - startMs;

      if (env.DD_API_KEY && shouldShipRequestLog(pathname, response.status)) {
        const statusLevel = response.status >= 500 ? 'error' : response.status >= 400 ? 'warn' : 'info';
        ctx.waitUntil(
          shipDatadogLog(env, {
            ddsource: 'cloudflare-workers',
            service: 'toggle-web',
            ddtags: `env:${ddEnv},product:toggle`,
            status: statusLevel,
            message: `${request.method} ${pathname} -> ${response.status} (${durationMs}ms)`,
            http: {
              method: request.method,
              status_code: response.status,
              url_details: { path: pathname },
            },
            duration_ms: durationMs,
            cf_ray: cfRay,
            colo: cf?.colo,
            country: cf?.country,
          }),
        );
      }

      return response;
    } catch (err) {
      const durationMs = Date.now() - startMs;
      if (env.DD_API_KEY) {
        ctx.waitUntil(
          shipDatadogLog(env, {
            ddsource: 'cloudflare-workers',
            service: 'toggle-web',
            ddtags: `env:${ddEnv},product:toggle`,
            status: 'error',
            message: `${request.method} ${pathname} threw (${durationMs}ms): ${err instanceof Error ? err.message : 'unknown error'}`,
            http: {
              method: request.method,
              status_code: 500,
              url_details: { path: pathname },
            },
            duration_ms: durationMs,
            cf_ray: cfRay,
            colo: cf?.colo,
            country: cf?.country,
          }),
        );
      }
      throw err;
    }
  },

  async scheduled(_controller: unknown, env: Env, ctx: Context): Promise<void> {
    if (env.TOGGLE_SITE_ONLY === '1') return;
    const origin = env.TOGGLE_APP_URL || 'http://localhost';
    const startMs = Date.now();
    const ddEnv = env.TOGGLE_ENVIRONMENT || 'production';
    const response = await app.fetch(
      new Request(new URL('/api/internal/cron', origin), {
        method: 'POST',
        headers: { authorization: `Bearer ${internalToken()}`, 'content-type': 'application/json' },
      }),
      env,
      ctx,
    );
    const durationMs = Date.now() - startMs;

    if (env.DD_API_KEY) {
      ctx.waitUntil(
        shipDatadogLog(env, {
          ddsource: 'cloudflare-workers',
          service: 'toggle-web',
          ddtags: `env:${ddEnv},product:toggle,job:cron`,
          status: response.ok ? 'info' : 'error',
          job: 'cron',
          message: `cron /api/internal/cron -> ${response.status} (${durationMs}ms)`,
          http: {
            method: 'POST',
            status_code: response.status,
            url_details: { path: '/api/internal/cron' },
          },
          duration_ms: durationMs,
        }),
      );
    }

    if (!response.ok) {
      throw new Error(`[toggle] cron failed: ${response.status}`);
    }
  },
};
