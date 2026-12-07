import type { Metadata } from 'next';
import { SiteFooter, SiteHeader } from '@/components/site-header';
import { metadataFor } from '@/lib/seo';
import { DEMO_RULESET } from '@/server/demo-data';
import { DemoSandbox } from './demo-sandbox';

export const metadata: Metadata = metadataFor('/demo');

export default function DemoPage() {
  return (
    <div className="flex min-h-dvh flex-col bg-bg text-fg">
      <SiteHeader />
      <main className="flex-1">
        <DemoSandbox initialRuleset={DEMO_RULESET} />
      </main>
      <SiteFooter />
    </div>
  );
}
