import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { JsonLd } from '@/components/json-ld';
import { getGuide, listGuides } from '@/lib/guides';
import { findPublicPage, lastModifiedOfPage, pageMetadata } from '@/lib/seo';
import { guideJsonLd } from '@/lib/structured-data';

export const dynamicParams = false;

export function generateStaticParams() {
  return listGuides().map((g) => ({ slug: g.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = findPublicPage(`/guides/${slug}`);
  return page ? pageMetadata(page) : {};
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export default async function GuidePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const guide = getGuide(slug);
  if (!guide) notFound();
  const entry = findPublicPage(`/guides/${guide.slug}`);
  const updated = entry ? lastModifiedOfPage(entry) : undefined;
  const others = listGuides().filter((g) => g.slug !== guide.slug);

  return (
    <div className="site-wrap pt-8 pb-24 md:pt-12">
      <JsonLd data={guideJsonLd(guide, updated)} />
      <article className="min-w-0 max-w-[760px]">
        <div className="mb-6 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line pb-3 text-sm text-fg-3">
          <Link href="/guides" className="hover:text-fg">
            All guides
          </Link>
          <span className="flex gap-4">
            {updated ? <span>Updated {formatDate(updated)}</span> : null}
            <Link href={`/guides/${guide.slug}.md`} className="hover:text-fg">
              View as Markdown
            </Link>
          </span>
        </div>
        <div className="x-prose" dangerouslySetInnerHTML={{ __html: guide.html }} />
      </article>

      <nav aria-label="More guides" className="mt-16 max-w-[760px] border-t border-line pt-8">
        <h2 className="text-md font-medium text-fg">More guides</h2>
        <ul className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          {others.map((g) => (
            <li key={g.slug}>
              <Link href={`/guides/${g.slug}`} className="text-fg-2 transition-colors hover:text-fg">
                {g.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <section className="mt-12 flex max-w-[760px] flex-col gap-4 border-t border-line pt-8 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-md text-base leading-relaxed text-fg-2">
          Try it on the free plan, or change rules and rollouts in the sandbox first. The sandbox needs no account.
        </p>
        <div className="flex shrink-0 gap-2">
          <Link href="/sign-up" className="site-btn site-btn-lg site-btn-primary">
            Start free
          </Link>
          <Link href="/demo" className="site-btn site-btn-lg site-btn-secondary">
            Open the sandbox
          </Link>
        </div>
      </section>
    </div>
  );
}
