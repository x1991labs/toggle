import type { Metadata } from 'next';
import Link from 'next/link';
import { JsonLd } from '@/components/json-ld';
import { COMPARE_CHECKED, listCompetitors } from '@/lib/compare';
import { metadataFor } from '@/lib/seo';
import { breadcrumbJsonLd, jsonLdGraph } from '@/lib/structured-data';
import { SITE } from '@/lib/site';

export const metadata: Metadata = metadataFor('/compare');

export default function CompareIndexPage() {
  const competitors = listCompetitors();
  return (
    <div className="site-wrap space-y-12 pt-12 pb-24 sm:pt-16">
      <JsonLd
        data={jsonLdGraph([
          breadcrumbJsonLd([
            { name: SITE.name, path: '/' },
            { name: 'Compare', path: '/compare' },
          ]),
        ])}
      />
      <header className="max-w-3xl">
        <h1 className="text-3xl font-semibold leading-[1.1] tracking-[-0.025em] text-fg sm:text-4xl">
          How Toggle compares with other feature flag tools
        </h1>
        <p className="mt-4 text-md leading-relaxed text-fg-2">
          Toggle does feature flags, percentage rollouts, scheduled changes and kill switches for small teams, and your
          users’ data stays in your app. The tools below do more, cost differently or run on your own servers. Each page
          says who the other tool suits and when it is the better pick.
        </p>
        <p className="mt-3 text-sm text-fg-3">Facts about other tools were checked on their own sites in {COMPARE_CHECKED}.</p>
      </header>

      <ul className="grid gap-4 md:grid-cols-2">
        {competitors.map((c) => (
          <li key={c.slug} className="site-sheet flex flex-col gap-3 p-6">
            <h2 className="text-xl font-semibold tracking-[-0.015em] text-fg">Toggle and {c.name}</h2>
            <p className="flex-1 text-base leading-relaxed text-fg-2">{c.summary}</p>
            <Link href={`/compare/${c.slug}`} className="x-link text-sm font-medium text-fg">
              Toggle vs {c.name}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
