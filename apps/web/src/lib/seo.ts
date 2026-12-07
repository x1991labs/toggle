/**
 * Search and sharing metadata for every public page, in one list. Pages build
 * their `metadata` from it, the sitemap lists it, the share images read their
 * headings from it, and tests check every entry has its own title, description
 * and canonical URL.
 */
import type { Metadata } from 'next';
import { listCompetitors } from './compare';
import { listDocPages } from './docs';
import { guideTitle, listGuides } from './guides';
import { lastModifiedOf } from './last-modified';
import { planFacts } from './plan-facts';
import { HOME_TITLE, SITE } from './site';

export { HOME_TITLE };

export interface PublicPage {
  /** Path without the origin: `/`, `/pricing`, `/docs/quickstart`. Also the canonical URL. */
  path: string;
  /** The full `<title>`, written for search: what the page is, plus Toggle. */
  title: string;
  /** Meta description, at most 155 characters. */
  description: string;
  /** Large text on the share image. */
  heading: string;
  /** Small label above the heading on the share image. */
  eyebrow?: string;
  kind: 'website' | 'article';
  /** Files the page is built from (relative to apps/web, or absolute), for its last-modified date. */
  sources: string[];
}

export const DESCRIPTION_MAX = 155;

/** Path of the share image for a page. The home page uses the root `opengraph-image`. */
export function shareImagePath(path: string): string {
  return path === '/' ? '/opengraph-image' : `/og${path}`;
}

export function docTitle(title: string): string {
  return `${title} — Toggle feature flag docs`;
}

export function listPublicPages(): PublicPage[] {
  const docs = listDocPages();
  const guides = listGuides();
  const competitors = listCompetitors();
  const names = competitors.map((c) => c.name);
  const nameList = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

  return [
    {
      path: '/',
      title: HOME_TITLE,
      description:
        'Feature flags for small teams: roll a change out to 1% of users, then everyone, or turn it off without a deploy. Flags evaluate in your app. Free to start.',
      heading: 'Feature flags and gradual rollouts for small teams',
      kind: 'website',
      sources: ['src/app/(site)/page.tsx', 'src/components/landing'],
    },
    {
      path: '/pricing',
      title: 'Toggle pricing: Free, Pro and Team plans for feature flags',
      description: planFacts().shortPriceSentence,
      heading: 'Free, Pro and Team plans',
      eyebrow: 'Pricing',
      kind: 'website',
      sources: ['src/app/(site)/pricing/page.tsx', 'src/components/landing/pricing-section.tsx', 'src/server/entitlements.ts'],
    },
    {
      path: '/demo',
      title: 'Toggle sandbox: try feature flag rules and rollouts in your browser',
      description:
        'Change targeting rules, prerequisites and percentage rollouts for three example flags and see what a user gets. Runs in your browser, no account needed.',
      heading: 'Try flag rules and rollouts in your browser',
      eyebrow: 'Sandbox',
      kind: 'website',
      sources: ['src/app/demo', 'src/server/demo-data.ts'],
    },
    {
      path: '/docs',
      title: 'Toggle docs: feature flag guides, SDKs and API reference',
      description:
        'Guides and reference for Toggle feature flags: the quickstart, SDKs for JavaScript, React and Python, gradual rollouts, the REST API, CLI and agent setup.',
      heading: 'Documentation',
      eyebrow: 'Docs',
      kind: 'website',
      sources: ['src/app/(site)/docs/page.tsx', ...docs.map((d) => d.sourcePath)],
    },
    ...docs.map(
      (d): PublicPage => ({
        path: `/docs/${d.slug}`,
        title: docTitle(d.title),
        description: d.description,
        heading: d.title,
        eyebrow: 'Docs',
        kind: 'article',
        sources: [d.sourcePath],
      }),
    ),
    {
      path: '/guides',
      title: 'Feature flag guides with working code — Toggle',
      description:
        'Practical feature flag guides with working code: Cloudflare Workers, Next.js, React, Python, percentage rollouts, kill switches and cleaning up old flags.',
      heading: 'Feature flag guides',
      eyebrow: 'Guides',
      kind: 'website',
      sources: ['src/app/(site)/guides/page.tsx', ...guides.map((g) => g.sourcePath)],
    },
    ...guides.map(
      (g): PublicPage => ({
        path: `/guides/${g.slug}`,
        title: guideTitle(g),
        description: g.description,
        heading: g.title,
        eyebrow: 'Guide',
        kind: 'article',
        sources: [g.sourcePath],
      }),
    ),
    {
      path: '/compare',
      title: `Toggle compared with ${nameList}`,
      description: `How Toggle compares with ${nameList} on pricing, rollouts, user data and the kind of team each tool suits.`,
      heading: 'How Toggle compares with other feature flag tools',
      eyebrow: 'Compare',
      kind: 'website',
      sources: ['src/app/(site)/compare/page.tsx', 'src/lib/compare.ts'],
    },
    ...competitors.map(
      (c): PublicPage => ({
        path: `/compare/${c.slug}`,
        title: `Toggle vs ${c.name}: feature flag tools compared`,
        description: c.summary,
        heading: `Toggle and ${c.name} compared`,
        eyebrow: 'Compare',
        kind: 'article',
        sources: ['src/app/(site)/compare/[slug]/page.tsx', 'src/lib/compare.ts', 'src/lib/plan-facts.ts'],
      }),
    ),
  ];
}

export function getPublicPage(path: string): PublicPage {
  const page = listPublicPages().find((p) => p.path === path);
  if (!page) throw new Error(`No public page registered for ${path}`);
  return page;
}

export function findPublicPage(path: string): PublicPage | null {
  return listPublicPages().find((p) => p.path === path) ?? null;
}

export function absoluteUrl(path: string): string {
  return path === '/' ? SITE.url : `${SITE.url}${path}`;
}

export function lastModifiedOfPage(page: PublicPage): Date | undefined {
  return lastModifiedOf(page.sources);
}

/** Metadata for a public page: title, description, canonical URL, Open Graph and Twitter card. */
export function pageMetadata(page: PublicPage): Metadata {
  const image = { url: shareImagePath(page.path), width: 1200, height: 630, alt: page.heading };
  return {
    title: { absolute: page.title },
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: {
      type: page.kind,
      siteName: SITE.name,
      locale: 'en_US',
      url: page.path,
      title: page.title,
      description: page.description,
      images: [image],
    },
    twitter: {
      card: 'summary_large_image',
      title: page.title,
      description: page.description,
      images: [image],
    },
  };
}

export function metadataFor(path: string): Metadata {
  return pageMetadata(getPublicPage(path));
}
