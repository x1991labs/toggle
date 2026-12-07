/**
 * Guides: one page per concrete question ("feature flags in Cloudflare Workers",
 * "how to do a percentage rollout"), from `guides/<slug>.md` at the repository root.
 * Frontmatter: `title` (the page's H1), `description` (at most 155 characters),
 * `order`, and `howto: true` for guides whose numbered `## 1. ...` sections are a
 * sequence of steps, described as a schema.org HowTo.
 */
import { listMarkdownPages, markdownTokens, plainText, headingAnchor, type MarkdownPage } from './markdown-content';

export type GuidePage = MarkdownPage;

export interface GuideStep {
  name: string;
  anchor: string;
  text: string;
}

export function listGuides(): GuidePage[] {
  return listMarkdownPages('guides');
}

export function getGuide(slug: string): GuidePage | null {
  return listGuides().find((g) => g.slug === slug) ?? null;
}

export function guideTitle(guide: Pick<GuidePage, 'title'>): string {
  return `${guide.title} — Toggle guide`;
}

const NUMBERED = /^(\d+)\.\s+(.+)$/;

/**
 * The steps of a `howto: true` guide: each `## 1. Name` heading, with the first
 * paragraph under it as the step's text. Empty for other guides.
 */
export function guideSteps(guide: GuidePage): GuideStep[] {
  if (guide.meta.howto !== 'true') return [];
  const steps: GuideStep[] = [];
  let current: GuideStep | null = null;
  for (const token of markdownTokens(guide.body)) {
    if (token.type === 'heading') {
      const match = token.depth === 2 ? NUMBERED.exec(token.text) : null;
      if (match) {
        current = { name: plainText(match[2]!), anchor: headingAnchor(token.text), text: '' };
        steps.push(current);
      } else if (token.depth <= 2) {
        current = null;
      }
    } else if (current && !current.text && token.type === 'paragraph') {
      current.text = plainText(token.text);
    }
  }
  return steps;
}
