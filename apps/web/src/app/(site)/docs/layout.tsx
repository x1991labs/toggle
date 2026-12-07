import type { ReactNode } from 'react';
import { DocsSidebarNav } from '@/components/docs-nav';
import { listDocPages } from '@/lib/docs';

export default function DocsLayout({ children }: { children: ReactNode }) {
  const pages = listDocPages();
  return (
    <div className="site-wrap grid grid-cols-1 gap-8 pt-8 pb-20 md:grid-cols-[200px_minmax(0,1fr)] md:gap-12 md:pt-12">
      <aside className="min-w-0 md:sticky md:top-20 md:self-start">
        <DocsSidebarNav pages={pages.map((p) => ({ slug: p.slug, title: p.title }))} />
      </aside>
      <article className="min-w-0 max-w-[760px]">{children}</article>
    </div>
  );
}
