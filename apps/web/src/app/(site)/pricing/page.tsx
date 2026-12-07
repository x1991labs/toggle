import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { PricingSection } from '@/components/landing/pricing-section';
import { metadataFor } from '@/lib/seo';
import { pricingJsonLd } from '@/lib/structured-data';

export const metadata: Metadata = metadataFor('/pricing');

const FAQ = [
  {
    q: 'What happens if I go over my monthly evaluations?',
    a: 'Nothing breaks. On Free and Pro the limit is soft: your flags keep evaluating in production and we tell you in Settings. Team includes 5 million evaluations a month and bills $2 per extra million, so it never stops either.',
  },
  {
    q: 'How do you count evaluations on Team?',
    a: 'From the counts your SDKs already send for usage charts: flag, variation, day and a number. Settings shows the running total and what any extra would cost for the current billing period.',
  },
  {
    q: 'Do you store user emails or other personal data?',
    a: 'No. Your app evaluates rules locally from a signed snapshot and only sends us variation counts.',
  },
  {
    q: 'How do I cancel?',
    a: 'Open Settings in your workspace, go to the Stripe billing portal and cancel there.',
  },
  {
    q: 'Can I switch away later?',
    a: 'Yes. Toggle ships an OpenFeature provider, so moving to another flag service means swapping one provider.',
  },
] as const;

export default function PricingPage() {
  return (
    <div className="site-wrap space-y-20 pt-12 pb-24 sm:pt-16">
      <JsonLd data={pricingJsonLd()} />
      <PricingSection title="h1" showBreakdownLink={false} />

      <section className="grid gap-8 border-t border-line pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <h2 className="text-2xl font-semibold tracking-[-0.02em] text-fg">Questions you probably have</h2>
        <dl className="divide-y divide-line">
          {FAQ.map((item) => (
            <div key={item.q} className="py-5 first:pt-0">
              <dt className="text-md font-medium text-fg">{item.q}</dt>
              <dd className="mt-1.5 text-base leading-relaxed text-fg-2">{item.a}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
