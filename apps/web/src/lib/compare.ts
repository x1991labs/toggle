/**
 * Comparison pages. Every statement about another product was checked on that
 * product's own website or docs in December 2026, and the page lists the sources.
 * If you change a claim, check it again and update the source. Toggle's side is
 * built from the plan definitions and the docs in this repo.
 */
import { formatCount, formatUsd, planFacts } from './plan-facts';

export const COMPARE_CHECKED = 'December 2026';

export interface CompareRow {
  label: string;
  toggle: string;
  them: string;
}

export interface Competitor {
  slug: 'launchdarkly' | 'unleash' | 'flagsmith' | 'posthog';
  name: string;
  /** One line for the index page and the meta description. Under 155 characters with the prefix. */
  summary: string;
  /** Who the other tool suits, in a sentence or two. */
  suitsThem: string;
  /** Who Toggle suits, against this tool. */
  suitsToggle: string;
  rows: CompareRow[];
  /** How they charge, as of COMPARE_CHECKED. Only figures shown on their own pricing page. */
  theirPricing: string[];
  /** When the other tool is the better choice. */
  pickThem: string[];
  sources: { label: string; url: string }[];
}

/** Toggle's side of every table, from this codebase. */
export function toggleSide() {
  const f = planFacts();
  const teamUsage = f.team.overage ? `, plus evaluations above ${formatCount(f.team.overage.includedEvaluations)} a month` : '';
  return {
    facts: f,
    fromPrice: formatUsd(f.pro.priceMonthlyCents),
    chargesFor: `${f.pro.name}: one monthly price. ${f.team.name}: per seat${teamUsage}.`,
    pricing: [
      f.priceSentence,
      `The free plan covers ${f.freePlanLimits}. ${f.pro.name} is for one person; ${f.team.name} is billed per seat.`,
      `On ${f.free.name} and ${f.pro.name} the evaluation limit is soft: if you go over, flags keep working and Settings tells you.`,
    ],
    localEvaluation: 'Yes. The SDK downloads the rules and checks flags in memory, in servers and in browsers.',
    userData: 'Never sent. SDKs send a count per flag and variation, nothing about your users.',
    rollouts: 'Yes, in steps as small as 0.001%.',
    scheduling: 'Yes, on every plan: scheduled changes and gradual rollout plans that ramp up on their own.',
    approvals: `${f.team.name} plan.`,
    audit: `${f.auditRetention}.`,
    experiments: 'No experiment statistics. Toggle does flags and rollouts only.',
    openFeature: 'Yes, a provider for the OpenFeature server SDK.',
    sdks: 'JavaScript and TypeScript (Node.js, Bun, Deno, Cloudflare Workers, browsers), React, Next.js and Python.',
    hosting: 'Hosted by x1991 Labs, or run it yourself on Cloudflare Workers with Postgres and Clerk. The app is open source under the AGPL-3.0 licence; the SDKs are MIT.',
  };
}

export function listCompetitors(): Competitor[] {
  const t = toggleSide();
  const from = t.fromPrice;

  return [
    {
      slug: 'launchdarkly',
      name: 'LaunchDarkly',
      summary: `LaunchDarkly covers flags, experiments, observability and enterprise controls. Toggle covers flags and rollouts, free or from ${from} a month.`,
      suitsThem:
        'LaunchDarkly is a full release platform: flags, experiments with statistics, session replay, error and log tracking, and enterprise controls, with more than 30 SDKs.',
      suitsToggle:
        'Toggle is for a small team that wants flags, percentage rollouts and a kill switch without a large bill, and without user data leaving its app.',
      rows: [
        { label: 'Free plan', toggle: `Yes: ${t.facts.freePlanLimits}.`, them: 'Yes, the Developer plan: 1 project, 3 environments, 5 service connections, 1,000 client-side monthly active users.' },
        { label: 'What paid plans charge for', toggle: t.chargesFor, them: 'Service connections (each server-side SDK in each environment, every replica counts) and client-side monthly active users. Seats and evaluations are not billed.' },
        { label: 'Flags checked in your app', toggle: t.localEvaluation, them: 'Server-side SDKs evaluate in-process. Client-side SDKs ask LaunchDarkly to evaluate.' },
        { label: 'User data sent to the service', toggle: t.userData, them: 'SDKs send context data, and the dashboard lists contexts that saw a flag. Attributes can be marked private.' },
        { label: 'Percentage rollouts', toggle: t.rollouts, them: 'Yes, down to 0.001%.' },
        { label: 'Scheduled flag changes', toggle: t.scheduling, them: 'Enterprise plan.' },
        { label: 'Approvals for changes', toggle: t.approvals, them: 'Foundation can request approvals. Enterprise can require them.' },
        { label: 'Audit log', toggle: t.audit, them: '30 days on Developer and Foundation, unlimited on Enterprise.' },
        { label: 'Experiments with statistics', toggle: t.experiments, them: 'Yes, on every plan, Bayesian or frequentist.' },
        { label: 'OpenFeature', toggle: t.openFeature, them: 'Official providers for several SDKs, including Node.js, Java, .NET and PHP.' },
      ],
      theirPricing: [
        'Developer is free with no time limit and includes 5 service connections and 1,000 client-side monthly active users.',
        'Foundation is pay as you go above those amounts: $10 per service connection a month billed yearly ($12 billed monthly), and $8.33 per 1,000 client-side monthly active users billed yearly ($10 billed monthly).',
        'Enterprise has custom pricing through their sales team.',
      ],
      pickThem: [
        'You want to run A/B tests with statistics in the same tool as your flags.',
        'You need SDKs for languages Toggle does not cover, such as Go, Java, .NET, Ruby, iOS or Android.',
        'You want session replay, errors and logs next to your releases.',
        'Your company needs enterprise controls and a sales contract.',
      ],
      sources: [
        { label: 'LaunchDarkly pricing', url: 'https://launchdarkly.com/pricing/' },
        { label: 'SDKs', url: 'https://launchdarkly.com/docs/sdk' },
        { label: 'Client-side and server-side SDKs', url: 'https://launchdarkly.com/docs/sdk/concepts/client-side-server-side' },
        { label: 'Analytics events and context data', url: 'https://launchdarkly.com/docs/sdk/concepts/events' },
        { label: 'Contexts list', url: 'https://launchdarkly.com/docs/home/flags/contexts-list' },
        { label: 'OpenFeature providers', url: 'https://launchdarkly.com/docs/sdk/openfeature' },
        { label: 'Experimentation', url: 'https://launchdarkly.com/docs/home/experimentation' },
      ],
    },
    {
      slug: 'unleash',
      name: 'Unleash',
      summary: `Unleash is open source and runs on your own servers, with paid plans per seat. Toggle is hosted for you, free or from ${from} a month.`,
      suitsThem:
        'Unleash is an open-source feature flag platform you can run yourself, with a paid hosted or self-hosted edition aimed at enterprises.',
      suitsToggle:
        'Toggle is for a small team that would rather not run a flag server, and wants a free plan to start and simple prices after that.',
      rows: [
        { label: 'Free option', toggle: `Hosted free plan: ${t.facts.freePlanLimits}.`, them: 'The open-source edition, which you host yourself: unlimited seats, 1 project, 2 environments, up to 5,000 flags.' },
        { label: 'What paid plans charge for', toggle: t.chargesFor, them: 'Seats. On their cloud, API requests above 53 million a month are billed too.' },
        { label: 'Run it on your own servers', toggle: t.hosting, them: 'Yes. The core is open source under the AGPL-3.0 licence and runs from a Docker image. A hosted cloud is also offered.' },
        { label: 'Flags checked in your app', toggle: t.localEvaluation, them: 'Backend SDKs evaluate locally. Frontend SDKs go through the Frontend API or Unleash Edge.' },
        { label: 'User data sent to the service', toggle: t.userData, them: 'Their docs say user data stays in your application and is not shared with the Unleash server.' },
        { label: 'Gradual rollouts', toggle: t.rollouts, them: 'Yes, through activation strategies.' },
        { label: 'Scheduled changes and release plans', toggle: t.scheduling, them: 'Scheduled change requests, release templates and milestones are Enterprise features.' },
        { label: 'Approvals for changes', toggle: t.approvals, them: 'Change requests on the paid plans, not in the open-source edition.' },
        { label: 'Experiments with statistics', toggle: t.experiments, them: 'Variants for A/B tests. Results are analysed in your own analytics tool.' },
        { label: 'OpenFeature', toggle: t.openFeature, them: 'Providers they maintain for Node.js, PHP, Python, Ruby, Rust, Swift and Android, plus community providers.' },
      ],
      theirPricing: [
        'The open-source edition is free and self-hosted.',
        'Pay-As-You-Go costs $75 per seat a month, billed monthly by card, with a 14-day trial. Self-hosting it needs at least 5 seats.',
        'On their cloud, Pay-As-You-Go includes 53 million API requests a month, then $5 per million.',
        'Enterprise contracts are quoted per customer.',
      ],
      pickThem: [
        'Flag data has to stay on your own infrastructure, or you are not allowed to use a hosted service.',
        'You need SDKs for Go, Java, .NET, Ruby, Rust, iOS, Android or Flutter.',
        'You are a larger company that wants enterprise support and a contract.',
      ],
      sources: [
        { label: 'Unleash pricing', url: 'https://www.getunleash.io/pricing' },
        { label: 'Unleash on GitHub (licence and Docker)', url: 'https://github.com/Unleash/unleash' },
        { label: 'Unleash overview', url: 'https://docs.getunleash.io/understanding-unleash/unleash-overview' },
        { label: 'SDK overview', url: 'https://docs.getunleash.io/reference/sdks' },
        { label: 'Change requests', url: 'https://docs.getunleash.io/reference/change-requests' },
        { label: 'Release templates', url: 'https://docs.getunleash.io/reference/release-templates' },
        { label: 'A/B testing guide', url: 'https://docs.getunleash.io/guides/a-b-testing' },
        { label: 'OpenFeature providers', url: 'https://docs.getunleash.io/reference/sdks/openfeature' },
      ],
    },
    {
      slug: 'flagsmith',
      name: 'Flagsmith',
      summary: `Flagsmith is open source, with hosted plans priced by requests and team members. Toggle is free or from ${from} a month and keeps user data in your app.`,
      suitsThem:
        'Flagsmith is an open-source feature flag and remote config service. You can use their cloud or run it yourself, and it has SDKs for many languages.',
      suitsToggle:
        'Toggle is for a small team that wants flags and rollouts without sending user identities or traits to a flag service.',
      rows: [
        { label: 'Free plan', toggle: `Yes: ${t.facts.freePlanLimits}.`, them: 'Yes: 50,000 requests a month and 1 team member.' },
        { label: 'What paid plans charge for', toggle: t.chargesFor, them: 'A monthly request allowance and a number of team members, with charges for requests over the allowance.' },
        { label: 'Run it on your own servers', toggle: t.hosting, them: 'Yes. The core is open source under the BSD-3-Clause licence. A supported self-hosted edition is part of Enterprise.' },
        { label: 'Flags checked in your app', toggle: t.localEvaluation, them: 'Server-side SDKs can evaluate locally or ask the Flagsmith API.' },
        { label: 'User data sent to the service', toggle: t.userData, them: 'Identities and their traits are stored in Flagsmith, unless you mark them transient. Local evaluation makes no network request per check.' },
        { label: 'Percentage rollouts', toggle: t.rollouts, them: 'Yes, as a percentage split inside a segment.' },
        { label: 'Scheduled flag changes', toggle: t.scheduling, them: 'Yes, on paid plans.' },
        { label: 'Approvals for changes', toggle: t.approvals, them: 'Change requests on Scale-Up and Enterprise.' },
        { label: 'Experiments with statistics', toggle: t.experiments, them: 'Multivariate flags for A/B tests. Built-in Bayesian statistics are in beta and need a data warehouse.' },
        { label: 'OpenFeature', toggle: t.openFeature, them: 'Providers for Go, Java, .NET, JavaScript, Kotlin, Python, Ruby, Rust and Swift.' },
      ],
      theirPricing: [
        'Free: $0 for 50,000 requests a month and 1 team member.',
        'Start-Up: $40 a month billed yearly or $45 billed monthly, for 1,000,000 requests a month and 3 team members.',
        'Scale-Up: $250 a month billed yearly or $300 billed monthly, for 5,000,000 or more requests a month and 5 to 20 team members.',
        'Enterprise, including self-hosting on your own servers, is through their sales team.',
      ],
      pickThem: [
        'You use remote config, for example JSON values per environment, as much as on/off flags.',
        'You need SDKs for Go, Java, .NET, Ruby, PHP, Rust, Elixir, iOS, Android or Flutter.',
        'You want flags and A/B test results in one place.',
      ],
      sources: [
        { label: 'Flagsmith pricing', url: 'https://www.flagsmith.com/pricing' },
        { label: 'Flagsmith on GitHub (licence)', url: 'https://github.com/Flagsmith/flagsmith' },
        { label: 'Server-side SDKs and local evaluation', url: 'https://docs.flagsmith.com/clients/server-side' },
        { label: 'Managing identities', url: 'https://docs.flagsmith.com/basic-features/managing-identities' },
        { label: 'Rollout by percentage', url: 'https://docs.flagsmith.com/managing-flags/rollout/rollout-by-percentage' },
        { label: 'Change requests', url: 'https://docs.flagsmith.com/administration-and-security/governance-and-compliance/change-requests' },
        { label: 'Experimentation', url: 'https://docs.flagsmith.com/experimentation' },
        { label: 'OpenFeature providers', url: 'https://docs.flagsmith.com/integrating-with-flagsmith/openfeature/' },
      ],
    },
    {
      slug: 'posthog',
      name: 'PostHog',
      summary: `PostHog bundles flags with analytics, replay and experiments, billed per request. Toggle does flags and rollouts only, free or from ${from} a month.`,
      suitsThem:
        'PostHog is a product analytics suite. Feature flags sit next to analytics, session replay, experiments and surveys, and target people using the data PostHog already has about them.',
      suitsToggle:
        'Toggle is for a team that already has its analytics elsewhere and wants flags that never see who its users are.',
      rows: [
        { label: 'Free allowance', toggle: `Free plan: ${t.facts.freePlanLimits}.`, them: '1,000,000 flag requests a month.' },
        { label: 'What paid plans charge for', toggle: t.chargesFor, them: 'Requests to their flags endpoint, at a price per request that drops with volume. No seats.' },
        { label: 'Flags checked in your app', toggle: t.localEvaluation, them: 'Server SDKs can evaluate locally with a secret API key. Each download of flag definitions is billed as requests.' },
        { label: 'User data sent to the service', toggle: t.userData, them: 'Targeting uses person properties stored in PostHog, usually from identify calls.' },
        { label: 'Percentage rollouts', toggle: t.rollouts, them: 'Yes, with release conditions on person properties, cohorts and groups.' },
        { label: 'Scheduled flag changes', toggle: t.scheduling, them: 'Yes.' },
        { label: 'Approvals for changes', toggle: t.approvals, them: 'In their Scale and Enterprise packages.' },
        { label: 'Experiments with statistics', toggle: t.experiments, them: 'Yes, Bayesian or frequentist, billed with flags.' },
        { label: 'Other tools in the same product', toggle: 'None. Keep your analytics where it is.', them: 'Product analytics, session replay, surveys, error tracking and more.' },
        { label: 'OpenFeature', toggle: t.openFeature, them: 'Official providers for Python, JavaScript and Java.' },
      ],
      theirPricing: [
        'The first 1,000,000 flag requests each month are free.',
        'From 1 to 2 million requests a month the price is $0.0001 per request, and it drops in steps as volume grows.',
        'There are no per-seat charges. Experiments share the flags bill and free allowance.',
      ],
      pickThem: [
        'You already use PostHog for analytics, so person properties and cohorts are there to target on.',
        'You want experiments, session replay and flags in one tool.',
        'You need SDKs for mobile apps, Go, Java, .NET, Ruby, PHP or Elixir.',
      ],
      sources: [
        { label: 'PostHog pricing', url: 'https://posthog.com/pricing' },
        { label: 'What you pay for per feature flag', url: 'https://posthog.com/docs/billing/what-you-pay-for-per-feature-flag' },
        { label: 'Local evaluation', url: 'https://posthog.com/docs/feature-flags/local-evaluation' },
        { label: 'Creating feature flags', url: 'https://posthog.com/docs/feature-flags/creating-feature-flags' },
        { label: 'Scheduled flag changes', url: 'https://posthog.com/docs/feature-flags/scheduled-flag-changes' },
        { label: 'Property overrides', url: 'https://posthog.com/docs/feature-flags/property-overrides' },
        { label: 'Experiments', url: 'https://posthog.com/docs/experiments' },
        { label: 'OpenFeature', url: 'https://posthog.com/docs/feature-flags/installation/openfeature' },
      ],
    },
  ];
}

export function getCompetitor(slug: string): Competitor | null {
  return listCompetitors().find((c) => c.slug === slug) ?? null;
}
