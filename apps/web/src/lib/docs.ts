import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';

export interface DocPage {
  slug: string;
  title: string;
  description: string;
  order: number;
  /** Absolute path of the Markdown file, for last-modified dates. */
  sourcePath: string;
  markdown: string;
  html: string;
}

function docsDir(): string {
  const fromApp = path.resolve(/* turbopackIgnore: true */ process.cwd(), '..', '..', 'docs');
  if (existsSync(/* turbopackIgnore: true */ fromApp)) return fromApp;
  return path.resolve(/* turbopackIgnore: true */ process.cwd(), 'docs');
}

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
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

export function listDocPages(): DocPage[] {
  const dir = docsDir();
  if (!existsSync(/* turbopackIgnore: true */ dir)) return [];
  const files = readdirSync(/* turbopackIgnore: true */ dir).filter((f) => f.endsWith('.md'));
  const pages: DocPage[] = [];
  for (const file of files) {
    const slug = file.replace(/\.md$/, '');
    const sourcePath = path.join(/* turbopackIgnore: true */ dir, file);
    const raw = readFileSync(/* turbopackIgnore: true */ sourcePath, 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    const html = marked.parse(body, { async: false }) as string;
    pages.push({
      slug,
      title: meta.title ?? slug,
      description: meta.description ?? '',
      order: Number(meta.order ?? 99),
      sourcePath,
      markdown: raw,
      html,
    });
  }
  return pages.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export function getDocPage(slug: string): DocPage | null {
  return listDocPages().find((p) => p.slug === slug) ?? null;
}
