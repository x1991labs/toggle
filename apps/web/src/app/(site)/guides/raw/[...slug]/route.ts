import { notFound } from 'next/navigation';
import { agentTextResponse } from '@/lib/agent-response';
import { getGuide } from '@/lib/guides';

// /guides/<slug>.md is rewritten here (next.config.ts). Rendered per request so links
// point at the server that served the page (local, self-hosted or public).

export async function GET(req: Request, { params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const guide = getGuide(slug.join('/').replace(/\.md$/, ''));
  if (!guide) notFound();
  return agentTextResponse(req, guide.markdown);
}
