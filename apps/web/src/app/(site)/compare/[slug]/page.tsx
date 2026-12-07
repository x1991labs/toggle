import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { JsonLd } from '@/components/json-ld';
import { COMPARE_CHECKED, getCompetitor, listCompetitors, toggleSide } from '@/lib/compare';
import { findPublicPage, pageMetadata } from '@/lib/seo';
import { breadcrumbJsonLd, jsonLdGraph } from '@/lib/structured-data';
import { SITE } from '@/lib/site';

export const dynamicParams = false;

export function generateStaticParams() {
  return listCompetitors().map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = findPublicPage(`/compare/${slug}`);
  return page ? pageMetadata(page) : {};
}

const H2 = 'text-2xl font-semibold tracking-[-0.02em] text-fg';

export default async function ComparePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const them = getCompetitor(slug);
  if (!them) notFound();
  const toggle = toggleSide();

  return (
    <div className="site-wrap space-y-16 pt-12 pb-24 sm:pt-16">
      <JsonLd
        data={jsonLdGraph([
          breadcrumbJsonLd([
            { name: SITE.name, path: '/' },
            { name: 'Compare', path: '/compare' },
            { name: `Toggle vs ${them.name}`, path: `/compare/${them.slug}` },
          ]),
        ])}
      />

      <header className="max-w-3xl">
        <Link href="/compare" className="x-link text-sm text-fg-2">
          All comparisons
        </Link>
        <h1 className="mt-4 text-3xl font-semibold leading-[1.1] tracking-[-0.025em] text-fg sm:text-4xl">
          Toggle or {them.name}?
        </h1>
        <p className="mt-4 text-md leading-relaxed text-fg-2">
          Both give you feature flags you can flip without a deploy. They are built for different teams, so here is what
          each one does, what it costs, and when you would be better off with {them.name}.
        </p>
      </header>

      <section className="grid gap-8 border-t border-line pt-10 md:grid-cols-2">
        <div>
          <h2 className={H2}>Who {them.name} suits</h2>
          <p className="mt-3 text-base leading-relaxed text-fg-2">{them.suitsThem}</p>
        </div>
        <div>
          <h2 className={H2}>Who Toggle suits</h2>
          <p className="mt-3 text-base leading-relaxed text-fg-2">{them.suitsToggle}</p>
        </div>
      </section>

      <section className="border-t border-line pt-10">
        <h2 className={H2}>Side by side</h2>
        <div className="x-prose mt-6">
          <table>
            <thead>
              <tr>
                <th scope="col" className="w-[22%]">
                  <span className="sr-only">Feature</span>
                </th>
                <th scope="col" className="w-[39%]">
                  Toggle
                </th>
                <th scope="col">{them.name}</th>
              </tr>
            </thead>
            <tbody>
              {them.rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="border-b-line py-[7px] align-top">
                    {row.label}
                  </th>
                  <td>{row.toggle}</td>
                  <td>{row.them}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="border-t border-line pt-10">
        <h2 className={H2}>How the pricing works</h2>
        <div className="mt-6 grid gap-8 md:grid-cols-2">
          <div>
            <h3 className="text-md font-medium text-fg">Toggle</h3>
            <ul className="mt-3 space-y-2 text-base leading-relaxed text-fg-2">
              {toggle.pricing.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className="mt-3 text-sm text-fg-3">
              Details on the{' '}
              <Link href="/pricing" className="x-link">
                pricing page
              </Link>
              .
            </p>
          </div>
          <div>
            <h3 className="text-md font-medium text-fg">{them.name}</h3>
            <ul className="mt-3 space-y-2 text-base leading-relaxed text-fg-2">
              {them.theirPricing.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className="mt-3 text-sm text-fg-3">
              As of {COMPARE_CHECKED}, from {them.name}’s pricing page. Prices change, so check theirs before you decide.
            </p>
          </div>
        </div>
      </section>

      <section className="border-t border-line pt-10">
        <h2 className={H2}>When to pick {them.name} instead</h2>
        <ul className="mt-4 max-w-3xl list-disc space-y-2 pl-5 text-base leading-relaxed text-fg-2">
          {them.pickThem.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      <section className="border-t border-line pt-10">
        <h2 className={H2}>Where these facts come from</h2>
        <p className="mt-3 max-w-3xl text-base leading-relaxed text-fg-2">
          Everything said about {them.name} on this page was checked on {them.name}’s own website and docs in{' '}
          {COMPARE_CHECKED}. If something has changed, write to{' '}
          <a href={`mailto:${SITE.email}`} className="x-link text-fg">
            {SITE.email}
          </a>{' '}
          and we will fix it.
        </p>
        <ul className="mt-4 space-y-1.5 text-sm">
          {them.sources.map((s) => (
            <li key={s.url}>
              <a href={s.url} target="_blank" rel="noreferrer" className="x-link text-fg-2">
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-4 border-t border-line pt-10 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-xl text-md leading-relaxed text-fg-2">
          Start on the free plan, or try flag rules and rollouts in the sandbox first. The sandbox needs no account.
        </p>
        <div className="flex gap-2">
          <Link href="/sign-up" className="site-btn site-btn-primary site-btn-lg">
            Start free
          </Link>
          <Link href="/demo" className="site-btn site-btn-secondary site-btn-lg">
            Open the sandbox
          </Link>
        </div>
      </section>
    </div>
  );
}
