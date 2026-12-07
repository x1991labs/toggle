import type { Metadata } from 'next';
import Link from 'next/link';
import { JsonLd } from '@/components/json-ld';
import { listGuides } from '@/lib/guides';
import { metadataFor } from '@/lib/seo';
import { breadcrumbJsonLd, jsonLdGraph } from '@/lib/structured-data';
import { SITE } from '@/lib/site';

export const metadata: Metadata = metadataFor('/guides');

export default function GuidesIndexPage() {
  const guides = listGuides();
  return (
    <div className="site-wrap space-y-10 pt-12 pb-24 sm:pt-16">
      <JsonLd
        data={jsonLdGraph([
          breadcrumbJsonLd([
            { name: SITE.name, path: '/' },
            { name: 'Guides', path: '/guides' },
          ]),
        ])}
      />
      <header className="max-w-3xl">
        <h1 className="text-3xl font-semibold leading-[1.1] tracking-[-0.025em] text-fg sm:text-4xl">Feature flag guides</h1>
        <p className="mt-4 text-md leading-relaxed text-fg-2">
          Each guide answers one question with code you can copy: where the flag check goes, what happens when something
          fails, and the mistakes to avoid. For every option and method, see the{' '}
          <Link href="/docs" className="x-link text-fg">
            docs
          </Link>
          .
        </p>
      </header>

      <ul className="max-w-3xl divide-y divide-line border-y border-line">
        {guides.map((g) => (
          <li key={g.slug}>
            <Link href={`/guides/${g.slug}`} className="group block py-5">
              <span className="text-md font-medium text-fg decoration-line-strong underline-offset-[3px] group-hover:underline">
                {g.title}
              </span>
              <span className="mt-1 block text-sm leading-relaxed text-fg-2">{g.description}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
