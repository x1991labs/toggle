import { notFound } from 'next/navigation';
import { renderShareImage } from '@/lib/og-image';
import { findPublicPage, listPublicPages } from '@/lib/seo';

// Share images for every public page except home (which uses app/opengraph-image.tsx).
// Pages under docs/[...slug] can't hold an opengraph-image file, so they all live here.
// Generated at build time; unknown paths are 404s.
export const dynamic = 'force-static';
export const dynamicParams = false;

export function generateStaticParams() {
  return listPublicPages()
    .filter((p) => p.path !== '/')
    .map((p) => ({ path: p.path.slice(1).split('/') }));
}

export async function GET(_req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const page = findPublicPage(`/${path.join('/')}`);
  if (!page || page.path === '/') notFound();
  return renderShareImage({ heading: page.heading, eyebrow: page.eyebrow });
}
