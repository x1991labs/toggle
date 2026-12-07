import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Metadata } from 'next';
import { describe, expect, it, vi } from 'vitest';
import sitemap from '@/app/sitemap';
import robots from '@/app/robots';
import { metadata as rootMetadata } from '@/app/layout';
import { metadata as homeMetadata } from '@/app/(site)/page';
import { metadata as pricingMetadata } from '@/app/(site)/pricing/page';
import { metadata as demoMetadata } from '@/app/demo/page';
import { metadata as docsIndexMetadata } from '@/app/(site)/docs/page';
import { generateMetadata as docMetadata } from '@/app/(site)/docs/[...slug]/page';
import { metadata as compareIndexMetadata } from '@/app/(site)/compare/page';
import { metadata as guidesIndexMetadata } from '@/app/(site)/guides/page';
import { generateMetadata as guideMetadata } from '@/app/(site)/guides/[slug]/page';
import { generateMetadata as compareMetadata, generateStaticParams as compareParams } from '@/app/(site)/compare/[slug]/page';
import { generateStaticParams as ogParams } from '@/app/og/[...path]/route';
import { GET as llmsGET } from '@/app/llms.txt/route';
import { JsonLd } from '@/components/json-ld';
import { listCompetitors, toggleSide } from '@/lib/compare';
import { getDocPage, listDocPages } from '@/lib/docs';
import { DESCRIPTION_MAX, listPublicPages, shareImagePath } from '@/lib/seo';
import { SITE } from '@/lib/site';
import { docJsonLd, homeJsonLd, pricingJsonLd, serializeJsonLd } from '@/lib/structured-data';
import { getPlanDefinitions } from '@/server/entitlements';

// The root layout loads Google fonts through next/font, which only works inside a Next build.
vi.mock('next/font/google', () => ({
  Familjen_Grotesk: () => ({ variable: '' }),
  Geist_Mono: () => ({ variable: '' }),
}));

type Node = Record<string, unknown>;

const STATIC_METADATA: Record<string, Metadata> = {
  '/': homeMetadata,
  '/pricing': pricingMetadata,
  '/demo': demoMetadata,
  '/docs': docsIndexMetadata,
  '/compare': compareIndexMetadata,
  '/guides': guidesIndexMetadata,
};

/** The metadata a public page actually exports, read from the page module. */
async function metadataForPath(p: string): Promise<Metadata> {
  if (STATIC_METADATA[p]) return STATIC_METADATA[p];
  const doc = p.match(/^\/docs\/(.+)$/);
  if (doc) return docMetadata({ params: Promise.resolve({ slug: doc[1]!.split('/') }) });
  const guide = p.match(/^\/guides\/([^/]+)$/);
  if (guide) return guideMetadata({ params: Promise.resolve({ slug: guide[1]! }) });
  const cmp = p.match(/^\/compare\/([^/]+)$/);
  if (cmp) return compareMetadata({ params: Promise.resolve({ slug: cmp[1]! }) });
  throw new Error(`No page module mapped for ${p}`);
}

const titleOf = (m: Metadata): string => {
  const t = m.title;
  if (typeof t === 'string') return t;
  if (t && typeof t === 'object' && 'absolute' in t && t.absolute) return t.absolute;
  throw new Error('page has no title of its own');
};

/** Sitemap entries that are HTML pages (the .md and .txt files for agents have no <title>). */
function htmlSitemapPaths(): string[] {
  return sitemap()
    .map((e) => new URL(e.url))
    .filter((u) => !/\.(md|txt)$/.test(u.pathname))
    .map((u) => u.pathname);
}

describe('page metadata', () => {
  it('gives every HTML page in the sitemap its own title and description', async () => {
    const paths = htmlSitemapPaths();
    expect(paths.length).toBeGreaterThan(20);
    const titles = new Map<string, string>();
    const descriptions = new Map<string, string>();
    for (const p of paths) {
      const m = await metadataForPath(p);
      const title = titleOf(m);
      const description = m.description ?? '';
      expect(title, p).toContain('Toggle');
      expect(description.length, `${p} description`).toBeGreaterThan(40);
      expect(description.length, `${p} description: ${description}`).toBeLessThanOrEqual(DESCRIPTION_MAX);
      expect(titles.get(title), `${p} reuses the title of ${titles.get(title)}`).toBeUndefined();
      expect(descriptions.get(description), `${p} reuses the description of ${descriptions.get(description)}`).toBeUndefined();
      titles.set(title, p);
      descriptions.set(description, p);
    }
  });

  it('gives every public page a canonical URL and matching share metadata', async () => {
    for (const page of listPublicPages()) {
      const m = await metadataForPath(page.path);
      expect(m.alternates?.canonical, page.path).toBe(page.path);
      const og = m.openGraph as Record<string, unknown> | undefined;
      const tw = m.twitter as Record<string, unknown> | undefined;
      expect(og?.title, page.path).toBe(titleOf(m));
      expect(og?.description, page.path).toBe(m.description);
      expect(og?.url, page.path).toBe(page.path);
      expect(tw?.card, page.path).toBe('summary_large_image');
      expect(tw?.title, page.path).toBe(titleOf(m));
      expect(tw?.description, page.path).toBe(m.description);
      const images = og?.images as Array<{ url: string }>;
      expect(images?.[0]?.url, page.path).toBe(shareImagePath(page.path));
    }
  });

  it('resolves canonical URLs against the public site', () => {
    expect(rootMetadata.metadataBase?.toString()).toBe(`${SITE.url}/`);
    // A canonical on the root layout would be inherited by every page.
    expect(rootMetadata.alternates?.canonical).toBeUndefined();
    expect((rootMetadata.twitter as Record<string, unknown>).card).toBe('summary_large_image');
  });

  it('puts feature flags in the home title', () => {
    expect(titleOf(homeMetadata).toLowerCase()).toContain('feature flags');
  });

  it('covers every public page file with an entry in the registry', () => {
    const appDir = path.resolve(process.cwd(), 'src/app');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (name === 'page.tsx') found.push(path.relative(appDir, path.dirname(full)));
      }
    };
    walk(appDir);
    const isPrivate = (route: string) => /^(app|cli|sign-in|sign-up)(\/|$)/.test(route);
    const routes = found
      .map((r) => r.split(path.sep).filter((s) => !/^\(.*\)$/.test(s)).join('/'))
      .filter((r) => !isPrivate(r));
    const registered = listPublicPages().map((p) => p.path);
    for (const route of routes) {
      const prefix = `/${route.replace(/\/?\[.*$/, '')}`.replace(/\/$/, '') || '/';
      const covered = route.includes('[') ? registered.some((p) => p.startsWith(`${prefix}/`)) : registered.includes(prefix);
      expect(covered, `src/app/${route}/page.tsx has no entry in lib/seo.ts`).toBe(true);
    }
  });
});

describe('sitemap and robots', () => {
  it('lists every public page and the compare pages, once each', () => {
    const urls = sitemap().map((e) => e.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const page of listPublicPages()) expect(urls).toContain(page.path === '/' ? SITE.url : `${SITE.url}${page.path}`);
    for (const c of listCompetitors()) expect(urls).toContain(`${SITE.url}/compare/${c.slug}`);
    expect(urls).toContain(`${SITE.url}/compare`);
  });

  it('dates entries from the files they are built from', () => {
    const now = Date.now();
    for (const entry of sitemap()) {
      expect(entry.lastModified, entry.url).toBeInstanceOf(Date);
      expect((entry.lastModified as Date).getTime(), entry.url).toBeLessThanOrEqual(now + 60_000);
    }
  });

  it('allows the compare pages', () => {
    const rules = robots().rules;
    const allow = (Array.isArray(rules) ? rules[0] : rules)?.allow;
    expect(allow).toContain('/compare');
  });
});

describe('share images', () => {
  it('has a generated image for every public page except home', () => {
    const generated = ogParams().map((p) => `/${p.path.join('/')}`);
    const expected = listPublicPages()
      .filter((p) => p.path !== '/')
      .map((p) => p.path);
    expect(generated.sort()).toEqual(expected.sort());
  });
});

describe('structured data', () => {
  const parse = (data: Node) => JSON.parse(serializeJsonLd(data)) as { '@context': string; '@graph': Node[] };
  const byType = (doc: { '@graph': Node[] }, type: string) => doc['@graph'].find((n) => n['@type'] === type);

  it('parses, and the SoftwareApplication offers match the plan definitions', () => {
    const plans = getPlanDefinitions();
    for (const doc of [parse(homeJsonLd()), parse(pricingJsonLd())]) {
      expect(doc['@context']).toBe('https://schema.org');
      const app = byType(doc, 'SoftwareApplication');
      expect(app?.applicationCategory).toBe('DeveloperApplication');
      const offers = app?.offers as Node[];
      expect(offers.map((o) => o.name)).toEqual([plans.free.name, plans.pro.name, plans.team.name]);
      for (const offer of offers) {
        const plan = Object.values(plans).find((p) => p.name === offer.name)!;
        expect(Number(offer.price)).toBe(plan.priceMonthlyCents / 100);
        expect(offer.priceCurrency).toBe('USD');
      }
      const team = offers.find((o) => o.name === plans.team.name)!;
      const specs = team.priceSpecification as Node[];
      expect(Number(specs[0]!.price)).toBe(plans.team.priceMonthlyCents / 100);
      if (plans.team.overage) expect(Number(specs[1]!.price)).toBe(plans.team.overage.centsPerMillion / 100);
      expect(byType(doc, 'Organization')?.name).toBe(SITE.company);
    }
  });

  it('describes doc pages as a TechArticle with breadcrumbs', () => {
    const page = getDocPage('quickstart')!;
    const doc = parse(docJsonLd(page, new Date('2026-12-01T00:00:00Z')));
    const article = byType(doc, 'TechArticle');
    expect(article?.headline).toBe(page.title);
    expect(article?.url).toBe(`${SITE.url}/docs/quickstart`);
    const crumbs = byType(doc, 'BreadcrumbList')?.itemListElement as Node[];
    expect(crumbs.map((c) => c.item)).toEqual([SITE.url, `${SITE.url}/docs`, `${SITE.url}/docs/quickstart`]);
  });

  it('escapes < so content cannot close the script tag', () => {
    const html = renderToStaticMarkup(createElement(JsonLd, { data: { '@context': 'https://schema.org', name: '</script><b>x</b>' } }));
    expect(html.startsWith('<script type="application/ld+json">')).toBe(true);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const inner = html.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
    expect(JSON.parse(inner).name).toBe('</script><b>x</b>');
  });
});

describe('comparison pages', () => {
  const OWN_SITES: Record<string, RegExp> = {
    launchdarkly: /^https:\/\/launchdarkly\.com\//,
    unleash: /^https:\/\/(www\.getunleash\.io|docs\.getunleash\.io|github\.com\/Unleash)\//,
    flagsmith: /^https:\/\/(www\.flagsmith\.com|docs\.flagsmith\.com|github\.com\/Flagsmith)\//,
    posthog: /^https:\/\/posthog\.com\//,
  };

  it('has a page per competitor, each sourced from the competitor’s own site', async () => {
    expect(compareParams().map((p) => p.slug)).toEqual(['launchdarkly', 'unleash', 'flagsmith', 'posthog']);
    for (const c of listCompetitors()) {
      expect(c.sources.length, c.slug).toBeGreaterThan(2);
      for (const s of c.sources) expect(s.url, `${c.slug}: ${s.url}`).toMatch(OWN_SITES[c.slug]!);
      expect(c.rows.length).toBeGreaterThanOrEqual(8);
      expect(c.pickThem.length).toBeGreaterThan(1);
    }
  });

  it('builds Toggle’s prices from the plan definitions', () => {
    const plans = getPlanDefinitions();
    const text = toggleSide().pricing.join(' ');
    expect(text).toContain(`$${(plans.pro.priceMonthlyCents / 100).toFixed(2)}`);
    expect(text).toContain(`$${(plans.team.priceMonthlyCents / 100).toFixed(2)}`);
  });

  it('follows the copy rules: no arrows, middle dots or emoji', () => {
    const text = JSON.stringify(listCompetitors());
    expect(text).not.toMatch(/[→·]/);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('lists the comparisons in llms.txt', async () => {
    const text = await llmsGET(new Request(`${SITE.url}/llms.txt`, { headers: { host: new URL(SITE.url).host } })).text();
    expect(text).toContain(`${SITE.url}/compare`);
    for (const c of listCompetitors()) expect(text).toContain(`${SITE.url}/compare/${c.slug}`);
  });
});

describe('docs', () => {
  it('keeps every doc description short enough for search results', () => {
    for (const page of listDocPages()) {
      expect(page.description.length, page.slug).toBeGreaterThan(0);
      expect(page.description.length, page.slug).toBeLessThanOrEqual(DESCRIPTION_MAX);
    }
  });
});
