import { appOrigin } from '@/server/http.ts';
import { SITE } from './site';

/**
 * Serves an agent-facing text document with links pointing at the deployment that served it,
 * so a self-hosted or local instance hands agents its own URLs instead of the public site's.
 */
export function agentTextResponse(req: Request, body: string, contentType = 'text/markdown; charset=utf-8'): Response {
  const origin = appOrigin(req).replace(/\/+$/, '');
  const text = origin && origin !== SITE.url ? body.replaceAll(SITE.url, origin) : body;
  return new Response(text, {
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
