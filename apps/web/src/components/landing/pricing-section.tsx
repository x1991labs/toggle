import Link from 'next/link';
import { Check } from 'lucide-react';

const PLANS = [
  {
    id: 'free',
    name: 'Free',
    price: '$0',
    cadence: 'forever',
    forWho: 'For side projects and for trying Toggle out.',
    cta: 'Start free',
    href: '/sign-up',
    highlight: false,
    features: ['1 project with 2 environments', 'Up to 10 active flags', '100,000 monthly evaluations', 'Full SDK and OpenFeature'],
  },
  {
    id: 'pro',
    name: 'Pro',
    price: '$9.99',
    cadence: 'per month',
    forWho: 'For one product with real users on it.',
    cta: 'Start Pro',
    href: '/app/settings',
    highlight: true,
    features: ['Unlimited projects and flags', '1,000,000 monthly evaluations', 'Protected production environments', '90-day audit log and kill alerts'],
  },
  {
    id: 'team',
    name: 'Team',
    price: '$19.99',
    cadence: 'per seat, per month',
    forWho: 'For a few people who share the same flags.',
    cta: 'Start Team',
    href: '/app/settings',
    highlight: false,
    features: [
      'Everything in Pro',
      '5,000,000 evaluations a month included, then $2 per extra million',
      'Shared organisation workspace',
      'Admin, member and viewer roles',
    ],
  },
] as const;

const COMPARISON = [
  { metric: 'Turn off a broken feature', toggle: 'Flip it in the dashboard', envVars: 'Edit config and redeploy' },
  { metric: 'Roll out to 10% of users', toggle: 'Built in, sticky per user', envVars: 'Write it yourself' },
  { metric: 'Target by plan or app version', toggle: 'Rules and segments', envVars: 'Write it yourself' },
  { metric: 'User data sent to Toggle', toggle: 'None, flags evaluate in your app', envVars: 'None' },
  { metric: 'Switching away later', toggle: 'OpenFeature provider', envVars: 'Nothing to switch' },
] as const;

export function PricingSection({ title = 'h2', showBreakdownLink = true }: { title?: 'h1' | 'h2'; showBreakdownLink?: boolean }) {
  const Heading = title;
  return (
    <section id="pricing" className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <Heading
            className={
              title === 'h1'
                ? 'text-3xl font-semibold leading-[1.1] tracking-[-0.025em] text-fg sm:text-4xl'
                : 'text-3xl font-semibold leading-[1.12] tracking-[-0.025em] text-fg'
            }
          >
            Pricing{title === 'h2' ? <>. <span className="text-fg-3">Free while it’s small.</span></> : null}
          </Heading>
          <p className="mt-2 text-md leading-relaxed text-fg-2">
            The free plan covers 100,000 evaluations a month, which is plenty for most side projects and early
            products. If you go over on Free or Pro, we warn you and your flags keep working.
          </p>
        </div>
        {showBreakdownLink ? (
          <Link href="/pricing" className="x-link text-sm font-medium text-fg">
            Compare plans and read the FAQ
          </Link>
        ) : null}
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {PLANS.map((plan) => (
          <div
            key={plan.id}
            className={`flex flex-col justify-between rounded-[var(--x-radius-lg)] border p-6 ${
              plan.highlight ? 'border-accent bg-raised shadow-[0_0_0_1px_var(--x-accent)]' : 'border-line bg-raised'
            }`}
          >
            <div>
              <h3 className="text-lg font-semibold text-fg">{plan.name}</h3>
              <p className="mt-1 text-sm text-fg-2">{plan.forWho}</p>
              <div className="mt-3 flex items-baseline gap-1.5">
                <span className="text-3xl font-semibold tracking-[-0.02em] text-fg tabular">{plan.price}</span>
                <span className="text-sm text-fg-3">{plan.cadence}</span>
              </div>
              <ul
                className={`mt-5 space-y-2 border-t pt-5 text-base text-fg-2 border-line`}
              >
                {plan.features.map((feat) => (
                  <li key={feat} className="flex items-start gap-2.5">
                    <Check
                      className={`mt-0.5 h-4 w-4 shrink-0 ${plan.highlight ? 'text-accent' : 'text-fg-3'}`}
                      aria-hidden="true"
                    />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>
            </div>
            <Link
              href={plan.href}
              className={`site-btn site-btn-lg mt-6 w-full ${plan.highlight ? 'site-btn-primary' : 'site-btn-secondary'}`}
            >
              {plan.cta}
            </Link>
          </div>
        ))}
      </div>

      <div className="rounded-[var(--x-radius-lg)] border border-line bg-raised sm:hidden">
        <h3 className="border-b border-line px-4 py-3 text-sm font-medium text-fg">Why not just use env vars?</h3>
        <dl className="divide-y divide-line">
          {COMPARISON.map((row) => (
            <div key={row.metric} className="px-4 py-3">
              <dt className="text-sm font-medium text-fg">{row.metric}</dt>
              <dd className="mt-1.5 grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <span className="text-fg-3">Toggle</span>
                <span className="text-fg">{row.toggle}</span>
                <span className="text-fg-3">Env vars</span>
                <span className="text-fg-2">{row.envVars}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="hidden overflow-x-auto rounded-[var(--x-radius-lg)] border border-line bg-raised sm:block">
        <table className="w-full border-collapse text-left text-base">
          <caption className="sr-only">Toggle compared with environment variables</caption>
          <thead>
            <tr className="border-b border-line text-sm text-fg-3">
              <th scope="col" className="px-5 py-3 font-medium">
                Why not just use env vars?
              </th>
              <th scope="col" className="bg-surface px-5 py-3 font-medium text-fg">
                Toggle
              </th>
              <th scope="col" className="px-5 py-3 font-medium">
                Env vars
              </th>
            </tr>
          </thead>
          <tbody>
            {COMPARISON.map((row) => (
              <tr key={row.metric} className="border-b border-line last:border-b-0">
                <th scope="row" className="px-5 py-3 font-medium text-fg">
                  {row.metric}
                </th>
                <td className="bg-surface px-5 py-3 text-fg">{row.toggle}</td>
                <td className="px-5 py-3 text-fg-2">{row.envVars}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
