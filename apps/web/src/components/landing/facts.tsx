/** Things that are true by construction of the SDK and engine, not measured claims. */
const FACTS = [
  { big: '0', label: 'network requests per flag check. The rules sit in memory inside your app.' },
  { big: '30 s', label: 'for a change to reach every server by polling. Turn on streaming and it arrives as you make it.' },
  { big: '100,000', label: 'buckets per flag, so a rollout can move in steps as small as 0.001%.' },
  { big: 'Last rules', label: 'stay loaded if we’re unreachable. Before the first download, your code’s default is used.' },
] as const;

const RUNTIMES = ['Node.js', 'Bun', 'Deno', 'Cloudflare Workers', 'Browsers', 'React', 'OpenFeature'] as const;

export function RuntimeStrip() {
  return (
    <div className="site-wrap mt-16 flex flex-col gap-4 sm:mt-20 lg:flex-row lg:items-center lg:gap-10">
      <p className="shrink-0 text-sm text-fg-2">Runs wherever your code does</p>
      <ul className="flex flex-wrap items-center gap-x-8 gap-y-3">
        {RUNTIMES.map((name) => (
          <li key={name} className="text-lg font-semibold tracking-[-0.02em] text-fg-3">
            {name}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Facts() {
  return (
    <dl className="grid gap-px overflow-hidden rounded-[var(--x-radius-lg)] border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
      {FACTS.map((fact) => (
        <div key={fact.big} className="bg-bg p-6">
          <dt className="text-4xl font-semibold tracking-[-0.035em] text-fg tabular">{fact.big}</dt>
          <dd className="mt-2 text-sm leading-relaxed text-fg-2">{fact.label}</dd>
        </div>
      ))}
    </dl>
  );
}
