import type { MetadataRoute } from 'next';
import { lastModifiedOf } from '@/lib/last-modified';
import { absoluteUrl, lastModifiedOfPage, listPublicPages } from '@/lib/seo';

/** Plain-text files for coding agents, with the source files they are built from. */
const AGENT_FILES: { path: string; sources: string[] }[] = [
  { path: '/setup.md', sources: ['src/app/setup.md', 'src/lib/agent-docs.ts'] },
  { path: '/SKILL.md', sources: ['src/app/SKILL.md', 'src/lib/agent-docs.ts'] },
  { path: '/llms.txt', sources: ['src/app/llms.txt', 'src/lib/docs.ts', 'src/lib/compare.ts', '../../docs', '../../guides'] },
  { path: '/llms-full.txt', sources: ['src/app/llms-full.txt', 'src/lib/agent-docs.ts', 'src/lib/agent-rules.ts', '../../docs', '../../guides'] },
];

// Prerendered at build, so last-modified dates come from git history (or file times for new files).
export default function sitemap(): MetadataRoute.Sitemap {
  const pages = listPublicPages().map((page) => ({
    url: absoluteUrl(page.path),
    lastModified: lastModifiedOfPage(page),
  }));
  const files = AGENT_FILES.map((f) => ({ url: absoluteUrl(f.path), lastModified: lastModifiedOf(f.sources) }));
  return [...pages, ...files];
}
