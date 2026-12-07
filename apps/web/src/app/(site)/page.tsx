import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { ClosingCta } from '@/components/landing/closing-cta';
import { EditorAndSdk } from '@/components/landing/editor-and-sdk';
import { Facts, RuntimeStrip } from '@/components/landing/facts';
import { Faq } from '@/components/landing/faq';
import { Hero } from '@/components/landing/hero';
import { PricingSection } from '@/components/landing/pricing-section';
import { UseCasesGrid } from '@/components/landing/use-cases-grid';
import { metadataFor } from '@/lib/seo';
import { homeJsonLd } from '@/lib/structured-data';

export const metadata: Metadata = metadataFor('/');

export default function HomePage() {
  return (
    <div className="pb-24 lg:pb-32">
      <JsonLd data={homeJsonLd()} />
      <Hero />
      <RuntimeStrip />

      <section data-theme="dark" className="site-band mt-20 py-16 text-fg lg:mt-28 lg:py-24">
        <div className="site-wrap space-y-16 lg:space-y-20">
          <EditorAndSdk />
          <Facts />
        </div>
      </section>

      <div className="site-wrap mt-24 space-y-24 lg:mt-32 lg:space-y-32">
        <UseCasesGrid />

        <PricingSection />

        <Faq />

        <ClosingCta />
      </div>
    </div>
  );
}
