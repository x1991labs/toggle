/**
 * Share images (Open Graph and Twitter cards) in Toggle's look: warm off-white,
 * ink text, and the red of the brand mark as the only colour. Rendered at build
 * time by app/opengraph-image.tsx and app/og/[...path]/route.tsx.
 */
import { ImageResponse } from 'next/og';
import { SITE } from './site';

export const OG_SIZE = { width: 1200, height: 630 } as const;

const BG = '#fbfaf7';
const INK = '#1a1917';
const INK_2 = '#5f5c55';
const LINE = '#e5e2da';
const ACCENT = '#DA322A';
const FAMILY = 'Familjen Grotesk';

type Weight = 400 | 600;

/**
 * Familjen Grotesk (SIL Open Font License) from Google Fonts, subset to the
 * characters on the image. Returns null when the network is unavailable; the
 * image then uses the renderer's built-in sans-serif.
 */
async function loadFont(weight: Weight, text: string): Promise<ArrayBuffer | null> {
  try {
    const cssUrl = `https://fonts.googleapis.com/css2?family=Familjen+Grotesk:wght@${weight}&text=${encodeURIComponent(text)}`;
    const css = await fetch(cssUrl, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.text() : ''));
    const src = css.match(/src:\s*url\(([^)]+)\)\s*format\('(?:opentype|truetype)'\)/)?.[1];
    if (!src) return null;
    const res = await fetch(src, { signal: AbortSignal.timeout(8000) });
    return res.ok ? await res.arrayBuffer() : null;
  } catch {
    return null;
  }
}

function BrandMark() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
      <svg width="40" height="40" viewBox="0 0 16 16">
        <circle cx="8" cy="8" r="5.6" fill="none" stroke={INK} strokeOpacity="0.2" strokeWidth="2.4" />
        <path d="M8 2.4 A5.6 5.6 0 1 1 2.4 8" fill="none" stroke={INK} strokeWidth="2.4" strokeLinecap="round" />
        <circle cx="2.4" cy="8" r="2.4" fill={ACCENT} />
      </svg>
      <div style={{ fontSize: 36, fontWeight: 600, color: INK, letterSpacing: '-0.02em' }}>{SITE.name}</div>
    </div>
  );
}

export interface ShareImageInput {
  heading: string;
  eyebrow?: string;
}

export async function renderShareImage({ heading, eyebrow }: ShareImageInput): Promise<ImageResponse> {
  const host = new URL(SITE.url).host;
  const small = `${SITE.name}${eyebrow ?? ''}${host}`;
  const [regular, semibold] = await Promise.all([loadFont(400, small), loadFont(600, `${SITE.name}${heading}`)]);
  const fonts = [
    ...(regular ? [{ name: FAMILY, data: regular, weight: 400 as const, style: 'normal' as const }] : []),
    ...(semibold ? [{ name: FAMILY, data: semibold, weight: 600 as const, style: 'normal' as const }] : []),
  ];
  const headingSize = heading.length > 44 ? 68 : 80;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          background: BG,
          padding: '64px 80px',
          fontFamily: fonts.length ? FAMILY : 'sans-serif',
        }}
      >
        <BrandMark />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {eyebrow ? <div style={{ fontSize: 30, color: INK_2 }}>{eyebrow}</div> : null}
          {/* One box per word, so lines only break between words (never at "self-hosting"'s hyphen). */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              fontSize: headingSize,
              fontWeight: 600,
              color: INK,
              lineHeight: 1.04,
              letterSpacing: '-0.035em',
              maxWidth: 1000,
            }}
          >
            {heading.split(/\s+/).map((word, i, words) => (
              <span key={i} style={{ marginRight: i < words.length - 1 ? '0.25em' : 0 }}>
                {word}
              </span>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', borderTop: `2px solid ${LINE}`, paddingTop: 24, fontSize: 26, color: INK_2 }}>{host}</div>
      </div>
    ),
    { ...OG_SIZE, fonts: fonts.length ? fonts : undefined },
  );
}
