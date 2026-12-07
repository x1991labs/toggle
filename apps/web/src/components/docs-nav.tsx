'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown } from 'lucide-react';

export function DocsSidebarNav({ pages }: { pages: Array<{ slug: string; title: string }> }) {
  const pathname = usePathname();
  const current = pages.find((p) => pathname === `/docs/${p.slug}`);

  const links = (
    <ul className="flex flex-col gap-0.5">
      {pages.map((p) => {
        const href = `/docs/${p.slug}`;
        const active = pathname === href;
        return (
          <li key={p.slug}>
            <Link
              href={href}
              aria-current={active ? 'page' : undefined}
              className={`block rounded-[var(--x-radius)] px-2.5 py-1.5 text-sm transition-colors ${
                active ? 'bg-selected font-medium text-fg' : 'text-fg-2 hover:bg-hover hover:text-fg'
              }`}
            >
              {p.title}
            </Link>
          </li>
        );
      })}
    </ul>
  );

  return (
    <nav aria-label="Documentation">
      <p className="mb-2 hidden px-2.5 text-xs font-medium text-fg-3 md:block">Documentation</p>
      <div className="hidden md:block">{links}</div>
      <details key={pathname} className="group rounded-[var(--x-radius)] border border-line bg-raised md:hidden">
        <summary className="flex h-10 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 truncate">
            <span className="text-fg-3">Docs / </span>
            <span className="font-medium text-fg">{current?.title ?? 'Documentation'}</span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-fg-3 transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="border-t border-line p-1.5">{links}</div>
      </details>
    </nav>
  );
}
