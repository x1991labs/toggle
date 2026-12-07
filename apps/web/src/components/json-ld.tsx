import { serializeJsonLd } from '@/lib/structured-data';

/** Structured data for search engines and AI answers. A plain script tag, not next/script: it is data, not code. */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}
