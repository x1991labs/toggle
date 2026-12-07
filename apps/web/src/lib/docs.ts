import { listMarkdownPages, type MarkdownPage } from './markdown-content';

/** A page under /docs, from `docs/<slug>.md`. */
export type DocPage = MarkdownPage;

export function listDocPages(): DocPage[] {
  return listMarkdownPages('docs');
}

export function getDocPage(slug: string): DocPage | null {
  return listDocPages().find((p) => p.slug === slug) ?? null;
}
