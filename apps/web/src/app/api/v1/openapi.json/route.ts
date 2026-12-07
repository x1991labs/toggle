import { buildOpenApiSpec } from '@/lib/agent-docs';

export const dynamic = 'force-static';

export async function GET() {
  return Response.json(buildOpenApiSpec(), {
    headers: { 'Cache-Control': 'public, max-age=300' },
  });
}
