/**
 * Markdown collections served by the site: the docs (`docs/*.md`) and the guides
 * (`guides/*.md`) at the repository root. Pages are read from disk when the files
 * are there (development, tests, the build). On Cloudflare Workers there is no file
 * system, so the same files come from `generated/markdown-bundle.ts`, which
 * `scripts/bundle-markdown.mjs` writes before every build. A test checks that the
 * bundle matches the files.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Marked, type Token, type Tokens } from 'marked';
import { MARKDOWN_BUNDLE, type MarkdownCollection } from '@/generated/markdown-bundle';

export type { MarkdownCollection };

export interface MarkdownPage {
  slug: string;
  title: string;
  description: string;
  order: number;
  /** Every frontmatter field, as written. */
  meta: Record<string, string>;
  /** Path of the Markdown file, for last-modified dates. Absolute when read from disk. */
  sourcePath: string;
  /** The whole file, frontmatter included. */
  markdown: string;
  /** The body without frontmatter. */
  body: string;
  html: string;
  /** `id`s of the headings in `html`, in order. */
  anchors: string[];
}

function collectionDir(name: MarkdownCollection): string | null {
  const fromApp = path.resolve(/* turbopackIgnore: true */ process.cwd(), '..', '..', name);
  if (existsSync(/* turbopackIgnore: true */ fromApp)) return fromApp;
  const fromRoot = path.resolve(/* turbopackIgnore: true */ process.cwd(), name);
  if (existsSync(/* turbopackIgnore: true */ fromRoot)) return fromRoot;
  return null;
}

export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  if (!raw.startsWith('---\n')) return { meta: {}, body: raw };
  const end = raw.indexOf('\n---\n', 4);
  if (end === -1) return { meta: {}, body: raw };
  const header = raw.slice(4, end);
  const body = raw.slice(end + 5);
  const meta: Record<string, string> = {};
  for (const line of header.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { meta, body };
}

/** GitHub-style heading anchor: lower case, punctuation dropped, spaces to hyphens. */
export function headingAnchor(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/&[a-z0-9#]+;/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/** Renders Markdown to HTML with an `id` on every heading, so links like `#errors` work. */
export function renderMarkdown(body: string): { html: string; anchors: string[] } {
  const anchors: string[] = [];
  const seen = new Map<string, number>();
  const md = new Marked({
    renderer: {
      heading({ tokens, depth, text }: Tokens.Heading) {
        const base = headingAnchor(text) || 'section';
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        const id = n === 0 ? base : `${base}-${n}`;
        anchors.push(id);
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
    },
  });
  const html = md.parse(body, { async: false }) as string;
  return { html, anchors };
}

/** Markdown inline text as plain text: links keep their text, code and emphasis lose their marks. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Top-level Markdown tokens, for code that needs the structure of a page (steps, sections). */
export function markdownTokens(body: string): Token[] {
  return new Marked().lexer(body);
}

function toPage(slug: string, sourcePath: string, raw: string): MarkdownPage {
  const { meta, body } = parseFrontmatter(raw);
  const { html, anchors } = renderMarkdown(body);
  return {
    slug,
    title: meta.title ?? slug,
    description: meta.description ?? '',
    order: Number(meta.order ?? 99),
    meta,
    sourcePath,
    markdown: raw,
    body,
    html,
    anchors,
  };
}

/** The raw files of a collection: from disk when present, otherwise from the build-time bundle. */
export function readCollectionFiles(name: MarkdownCollection): Array<{ file: string; sourcePath: string; raw: string }> {
  const dir = collectionDir(name);
  if (dir) {
    return readdirSync(/* turbopackIgnore: true */ dir)
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .sort()
      .map((file) => {
        const sourcePath = path.join(/* turbopackIgnore: true */ dir, file);
        return { file, sourcePath, raw: readFileSync(/* turbopackIgnore: true */ sourcePath, 'utf8') };
      });
  }
  return Object.entries(MARKDOWN_BUNDLE[name])
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, raw]) => ({ file, sourcePath: `../../${name}/${file}`, raw }));
}

const cache = new Map<MarkdownCollection, MarkdownPage[]>();

export function listMarkdownPages(name: MarkdownCollection): MarkdownPage[] {
  // Files only change between builds in production; in development, re-read them so edits show up.
  const cached = process.env.NODE_ENV === 'production' ? cache.get(name) : undefined;
  if (cached) return cached;
  const pages = readCollectionFiles(name)
    .map(({ file, sourcePath, raw }) => toPage(file.replace(/\.md$/, ''), sourcePath, raw))
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  cache.set(name, pages);
  return pages;
}
