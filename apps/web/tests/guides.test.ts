import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Metadata } from 'next';
import { describe, expect, it } from 'vitest';
import sitemap from '@/app/sitemap';
import robots from '@/app/robots';
import ComparePage, { generateStaticParams as compareParams } from '@/app/(site)/compare/[slug]/page';
import CompareIndexPage from '@/app/(site)/compare/page';
import GuidePage, { generateMetadata as guideMetadata, generateStaticParams as guideParams } from '@/app/(site)/guides/[slug]/page';
import GuidesIndexPage, { metadata as guidesIndexMetadata } from '@/app/(site)/guides/page';
import { GET as guideRawGET } from '@/app/(site)/guides/raw/[...slug]/route';
import { GET as llmsGET } from '@/app/llms.txt/route';
import { GET as llmsFullGET } from '@/app/llms-full.txt/route';
import { SiteFooter } from '@/components/site-header';
import { listDocPages } from '@/lib/docs';
import { guideSteps, listGuides } from '@/lib/guides';
import { markdownTokens } from '@/lib/markdown-content';
import { DESCRIPTION_MAX, listPublicPages } from '@/lib/seo';
import { SITE } from '@/lib/site';
import { guideJsonLd, serializeJsonLd } from '@/lib/structured-data';
import { MARKDOWN_BUNDLE } from '@/generated/markdown-bundle';

const guides = listGuides();
const host = { headers: { host: new URL(SITE.url).host } };

const titleOf = (m: Metadata): string => {
  const t = m.title;
  if (t && typeof t === 'object' && 'absolute' in t && t.absolute) return t.absolute;
  throw new Error('page has no title of its own');
};

/** Words of prose and code in a guide body, frontmatter excluded. */
const wordCount = (body: string) => body.split(/\s+/).filter(Boolean).length;

describe('guides content', () => {
  it('has the ten guides, each with its own slug and order', () => {
    expect(guides.length).toBe(10);
    expect(new Set(guides.map((g) => g.order)).size).toBe(guides.length);
    expect(guideParams().map((p) => p.slug).sort()).toEqual(guides.map((g) => g.slug).sort());
  });

  it('gives every guide a unique title and a description of at most 155 characters', () => {
    const titles = new Set<string>();
    const descriptions = new Set<string>();
    for (const g of guides) {
      expect(g.title.length, g.slug).toBeGreaterThan(10);
      expect(g.description.length, g.slug).toBeGreaterThan(80);
      expect(g.description.length, `${g.slug}: ${g.description}`).toBeLessThanOrEqual(DESCRIPTION_MAX);
      expect(titles.has(g.title), g.slug).toBe(false);
      expect(descriptions.has(g.description), g.slug).toBe(false);
      titles.add(g.title);
      descriptions.add(g.description);
    }
  });

  it('has exactly one H1 per guide, matching its title, and a short answer right under it', () => {
    for (const g of guides) {
      const tokens = markdownTokens(g.body).filter((t) => t.type !== 'space');
      const h1s = tokens.filter((t) => t.type === 'heading' && t.depth === 1);
      expect(h1s.map((t) => (t as { text: string }).text), g.slug).toEqual([g.title]);
      expect(tokens[0]?.type, g.slug).toBe('heading');
      // The answer an assistant would quote: the first paragraph, two or three sentences.
      expect(tokens[1]?.type, g.slug).toBe('paragraph');
      const sentences = (tokens[1] as { text: string }).text.split(/[.!?](\s|$)/).filter((s) => s.trim().length > 1);
      expect(sentences.length, g.slug).toBeGreaterThanOrEqual(2);
      expect(sentences.length, g.slug).toBeLessThanOrEqual(4);
    }
  });

  it('keeps every guide between 600 and 1,400 words', () => {
    for (const g of guides) {
      const words = wordCount(g.body);
      expect(words, g.slug).toBeGreaterThanOrEqual(600);
      expect(words, g.slug).toBeLessThanOrEqual(1400);
    }
  });

  it('links each guide to docs pages and other guides', () => {
    for (const g of guides) {
      const docLinks = new Set(g.body.match(/\]\(\/docs\/[a-z0-9-]+/g) ?? []);
      const guideLinks = new Set((g.body.match(/\]\(\/guides\/[a-z0-9-]+/g) ?? []).filter((l) => !l.endsWith(`/${g.slug}`)));
      expect(docLinks.size, `${g.slug} links to docs`).toBeGreaterThanOrEqual(2);
      expect(guideLinks.size, `${g.slug} links to other guides`).toBeGreaterThanOrEqual(1);
    }
  });

  it('follows the copy rules', () => {
    for (const g of guides) {
      const text = g.markdown;
      expect(text, g.slug).not.toMatch(/[→·]/);
      expect(text, g.slug).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text, g.slug).not.toMatch(/\b(just|simply|easy|easily|seamless(ly)?|leverage|unlock|empower)\b/i);
      expect(text, g.slug).not.toMatch(/GDPR[- ]compliant/i);
    }
  });

  it('is linked from the docs', () => {
    const docs = listDocPages().map((d) => d.body).join('\n');
    for (const g of guides) expect(docs, `no doc links to /guides/${g.slug}`).toContain(`(/guides/${g.slug})`);
  });
});

describe('guides SEO plumbing', () => {
  it('gives every guide its own title, description, canonical URL and share image', async () => {
    for (const g of guides) {
      const m = await guideMetadata({ params: Promise.resolve({ slug: g.slug }) });
      expect(titleOf(m), g.slug).toContain('Toggle');
      expect(titleOf(m), g.slug).toContain(g.title);
      expect(m.description, g.slug).toBe(g.description);
      expect(m.alternates?.canonical, g.slug).toBe(`/guides/${g.slug}`);
      const images = (m.openGraph as { images: Array<{ url: string }> }).images;
      expect(images[0]?.url, g.slug).toBe(`/og/guides/${g.slug}`);
    }
    expect(guidesIndexMetadata.alternates?.canonical).toBe('/guides');
  });

  it('lists the guides in the sitemap with a last-modified date', () => {
    const entries = new Map(sitemap().map((e) => [e.url, e]));
    for (const p of ['/guides', ...guides.map((g) => `/guides/${g.slug}`)]) {
      const entry = entries.get(`${SITE.url}${p}`);
      expect(entry, p).toBeDefined();
      expect(entry!.lastModified, p).toBeInstanceOf(Date);
    }
  });

  it('allows the guides in robots.txt', () => {
    const rules = robots().rules;
    const allow = (Array.isArray(rules) ? rules[0] : rules)?.allow;
    expect(allow).toContain('/guides');
  });

  it('lists every guide in a Guides section of llms.txt', async () => {
    const text = await llmsGET(new Request(`${SITE.url}/llms.txt`, host)).text();
    const section = text.slice(text.indexOf('## Guides'), text.indexOf('## Comparisons'));
    expect(section.startsWith('## Guides')).toBe(true);
    for (const g of guides) expect(section).toContain(`(${SITE.url}/guides/${g.slug}.md): ${g.description}`);
  });

  it('includes the full text of every guide in llms-full.txt', async () => {
    const text = await llmsFullGET(new Request(`${SITE.url}/llms-full.txt`, host)).text();
    for (const g of guides) {
      expect(text).toContain(`<!-- guides/${g.slug}.md -->`);
      expect(text).toContain(g.markdown.trim());
    }
  });

  it('serves each guide as Markdown, and 404s unknown ones', async () => {
    const g = guides[0]!;
    const res = await guideRawGET(new Request(`${SITE.url}/guides/${g.slug}.md`, host), {
      params: Promise.resolve({ slug: [`${g.slug}.md`] }),
    });
    expect(res.headers.get('content-type')).toContain('text/markdown');
    expect(await res.text()).toBe(g.markdown);
    await expect(
      guideRawGET(new Request(`${SITE.url}/guides/nope.md`, host), { params: Promise.resolve({ slug: ['nope.md'] }) }),
    ).rejects.toThrow();
  });

  it('describes every guide as a TechArticle with breadcrumbs, and step-by-step guides as a HowTo', () => {
    for (const g of guides) {
      const doc = JSON.parse(serializeJsonLd(guideJsonLd(g, new Date('2026-12-01T00:00:00Z')))) as { '@graph': Array<Record<string, unknown>> };
      const byType = (type: string) => doc['@graph'].find((n) => n['@type'] === type);
      expect(byType('TechArticle')?.headline, g.slug).toBe(g.title);
      expect(byType('TechArticle')?.url, g.slug).toBe(`${SITE.url}/guides/${g.slug}`);
      const crumbs = byType('BreadcrumbList')?.itemListElement as Array<{ item: string }>;
      expect(crumbs.map((c) => c.item), g.slug).toEqual([SITE.url, `${SITE.url}/guides`, `${SITE.url}/guides/${g.slug}`]);

      const steps = guideSteps(g);
      const howTo = byType('HowTo');
      if (g.meta.howto === 'true') {
        expect(steps.length, g.slug).toBeGreaterThanOrEqual(3);
        expect(howTo, g.slug).toBeDefined();
        for (const s of steps) {
          expect(g.anchors, `${g.slug}#${s.anchor}`).toContain(s.anchor);
          expect(s.text.length, `${g.slug}: ${s.name}`).toBeGreaterThan(20);
        }
      } else {
        expect(howTo, g.slug).toBeUndefined();
      }
    }
  });
});

describe('the Markdown bundle for Workers', () => {
  it('matches the docs and guides on disk', () => {
    const appDir = process.cwd();
    // Exits 1 with a message when src/generated/markdown-bundle.ts is stale.
    execFileSync(process.execPath, [path.join(appDir, 'scripts/bundle-markdown.mjs'), '--check'], { cwd: appDir, stdio: 'pipe' });
    expect(Object.keys(MARKDOWN_BUNDLE.guides).sort()).toEqual(guides.map((g) => `${g.slug}.md`).sort());
    expect(Object.keys(MARKDOWN_BUNDLE.docs).sort()).toEqual(listDocPages().map((d) => `${d.slug}.md`).sort());
    for (const g of guides) expect(MARKDOWN_BUNDLE.guides[`${g.slug}.md`]).toBe(g.markdown);
  });
});

describe('internal links', () => {
  const publicPaths = new Set(listPublicPages().map((p) => p.path));
  // Agent files and app entry points, each served by a route under src/app.
  const otherRoutes: Record<string, string> = {
    '/setup.md': 'src/app/setup.md',
    '/SKILL.md': 'src/app/SKILL.md',
    '/llms.txt': 'src/app/llms.txt',
    '/llms-full.txt': 'src/app/llms-full.txt',
    '/agents/toggle.md': 'src/app/agents/toggle.md',
    '/agents/toggle.mdc': 'src/app/agents/toggle.mdc',
    '/.well-known/skills/toggle/SKILL.md': 'src/app/.well-known/skills/toggle/SKILL.md',
    '/api/v1/openapi.json': 'src/app/api/v1/openapi.json',
    '/sign-up': 'src/app/sign-up',
    '/sign-in': 'src/app/sign-in',
    '/app': 'src/app/app',
  };
  const anchorsByPath = new Map<string, string[]>([
    ...listDocPages().map((d): [string, string[]] => [`/docs/${d.slug}`, d.anchors]),
    ...guides.map((g): [string, string[]] => [`/guides/${g.slug}`, g.anchors]),
  ]);

  let checked = 0;

  function check(from: string, html: string, broken: string[]) {
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      const decoded = href!.replace(/&amp;/g, '&');
      if (/^(mailto:|#)/.test(decoded)) continue;
      const url = new URL(decoded, `${SITE.url}${from}`);
      if (url.origin !== SITE.url) continue;
      checked++;
      const p = url.pathname.replace(/\/$/, '') || '/';
      const raw = p.match(/^\/(docs|guides)\/([a-z0-9-]+)\.md$/);
      const ok = raw ? anchorsByPath.has(`/${raw[1]}/${raw[2]}`) : publicPaths.has(p) || p in otherRoutes;
      if (!ok) {
        broken.push(`${from} -> ${decoded}`);
        continue;
      }
      const anchor = url.hash.slice(1);
      const anchors = anchorsByPath.get(p);
      if (anchor && anchors && !anchors.includes(anchor)) broken.push(`${from} -> ${decoded} (no such heading)`);
    }
  }

  it('lists only routes that exist', () => {
    for (const [route, dir] of Object.entries(otherRoutes)) expect(existsSync(path.resolve(process.cwd(), dir)), route).toBe(true);
  });

  it('has no broken internal links in the docs, guides, comparisons or footer', async () => {
    const broken: string[] = [];
    for (const d of listDocPages()) check(`/docs/${d.slug}`, d.html, broken);
    for (const g of guides) {
      check(`/guides/${g.slug}`, g.html, broken);
      const page = (await GuidePage({ params: Promise.resolve({ slug: g.slug }) })) as ReactElement;
      check(`/guides/${g.slug}`, renderToStaticMarkup(page), broken);
    }
    check('/guides', renderToStaticMarkup(createElement(GuidesIndexPage)), broken);
    check('/compare', renderToStaticMarkup(createElement(CompareIndexPage)), broken);
    for (const { slug } of compareParams()) {
      const page = (await ComparePage({ params: Promise.resolve({ slug }) })) as ReactElement;
      check(`/compare/${slug}`, renderToStaticMarkup(page), broken);
    }
    check('/', renderToStaticMarkup(createElement(SiteFooter)), broken);
    expect(broken).toEqual([]);
    expect(checked).toBeGreaterThan(300);
  });

  it('puts the guides in the footer', () => {
    const footer = renderToStaticMarkup(createElement(SiteFooter));
    expect(footer).toContain('href="/guides"');
  });
});
