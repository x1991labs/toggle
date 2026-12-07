import type { Metadata } from 'next';
import Link from 'next/link';
import { listDocPages } from '@/lib/docs';
import { metadataFor } from '@/lib/seo';

export const metadata: Metadata = metadataFor('/docs');

export default function DocsIndexPage() {
  const pages = listDocPages();
  const first = pages[0];
  return (
    <div>
      <h1 className="text-[28px] leading-[1.2] font-semibold tracking-[-0.02em] text-fg">Toggle documentation</h1>
      <p className="mt-3 max-w-[60ch] text-base leading-relaxed text-fg-2">
        {first ? (
          <>
            New here? Start with the{' '}
            <Link href={`/docs/${first.slug}`} className="x-link text-fg">
              {first.title.toLowerCase()}
            </Link>
            : create a flag and check it in your code.{' '}
          </>
        ) : null}
        Each page is also served as Markdown for coding agents: add .md to its address.
      </p>
      <ul className="mt-8 divide-y divide-line border-y border-line">
        {pages.map((p) => (
          <li key={p.slug}>
            <Link href={`/docs/${p.slug}`} className="group block py-4">
              <span className="text-md font-medium text-fg decoration-line-strong underline-offset-[3px] group-hover:underline">
                {p.title}
              </span>
              {p.description ? <span className="mt-1 block text-sm leading-relaxed text-fg-2">{p.description}</span> : null}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
