import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { JsonLd } from '@/components/json-ld';
import { getDocPage, listDocPages } from '@/lib/docs';
import { findPublicPage, lastModifiedOfPage, pageMetadata } from '@/lib/seo';
import { docJsonLd } from '@/lib/structured-data';

export function generateStaticParams() {
  return listDocPages().map((p) => ({ slug: [p.slug] }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string[] }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = findPublicPage(`/docs/${slug.join('/')}`);
  return page ? pageMetadata(page) : {};
}

export default async function DocDetailPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const page = getDocPage(slug.join('/'));
  if (!page) notFound();
  const entry = findPublicPage(`/docs/${page.slug}`);

  return (
    <div>
      <JsonLd data={docJsonLd(page, entry ? lastModifiedOfPage(entry) : undefined)} />
      <div className="mb-6 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line pb-3 text-sm text-fg-3">
        <span className="min-w-0">{page.description}</span>
        <Link href={`/docs/${page.slug}.md`} className="shrink-0 hover:text-fg">
          View as Markdown
        </Link>
      </div>
      <div className="x-prose" dangerouslySetInnerHTML={{ __html: page.html }} />
    </div>
  );
}
