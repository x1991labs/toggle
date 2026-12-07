import { notFound } from 'next/navigation';
import { agentTextResponse } from '@/lib/agent-response';
import { getDocPage } from '@/lib/docs';

// Rendered per request so links point at the server that served the page (local, self-hosted or public).

export async function GET(req: Request, { params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const rawSlug = slug.join('/').replace(/\.md$/, '');
  const page = getDocPage(rawSlug);
  if (!page) notFound();
  return agentTextResponse(req, page.markdown);
}
