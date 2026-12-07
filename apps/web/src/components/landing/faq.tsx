import Link from 'next/link';
import type { ReactNode } from 'react';

const QUESTIONS: { q: string; a: ReactNode }[] = [
  {
    q: 'What happens to my app if Toggle goes down?',
    a: 'Nothing you’d notice. Flags are checked in your process against the last rules the SDK downloaded, and it keeps using them until it can reach us again. Give it a storage adapter and those rules survive restarts too. If it has never downloaded anything, every check returns the default you wrote in code.',
  },
  {
    q: 'Do you see my users’ data?',
    a: 'No. User IDs, emails and attributes are evaluated inside your app and never sent to us. Telemetry is a count per flag and variation, and you can turn it off.',
  },
  {
    q: 'Does checking a flag slow anything down?',
    a: 'A check is a function call against rules already in memory. There is no network request per check, so you can call it in a hot path.',
  },
  {
    q: 'Will it work with my stack?',
    a: (
      <>
        The SDK runs in Node.js 22+, Bun, Deno, Cloudflare Workers and the browser, with React hooks and an
        OpenFeature provider. Anything else can use the{' '}
        <Link href="/docs/rest-api" className="x-link text-fg">
          REST API
        </Link>
        .
      </>
    ),
  },
  {
    q: 'Can my coding agent set it up?',
    a: (
      <>
        Yes. Paste one prompt into Claude Code, Cursor or Codex and it follows our setup guide, keeps your SDK key in a
        gitignored env file and checks the key works.{' '}
        <Link href="/docs/ai-agents" className="x-link text-fg">
          How it works
        </Link>
      </>
    ),
  },
  {
    q: 'What if I want to leave?',
    a: 'Use the OpenFeature provider and your code talks to a standard interface, so moving to another provider means swapping one line. When a flag has done its job, archive it in the dashboard and delete the check from your code.',
  },
];

export function Faq() {
  return (
    <section className="grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
      <h2 className="max-w-[18ch] text-3xl leading-[1.12] font-semibold tracking-[-0.025em] text-fg">
        Questions people ask before they switch it on
      </h2>
      <div className="divide-y divide-line border-y border-line">
        {QUESTIONS.map((item) => (
          <details key={item.q} className="group">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-md font-medium text-fg [&::-webkit-details-marker]:hidden">
              {item.q}
              <span
                aria-hidden="true"
                className="relative h-3.5 w-3.5 shrink-0 before:absolute before:top-1/2 before:left-0 before:h-[1.5px] before:w-full before:-translate-y-1/2 before:bg-fg-2 after:absolute after:top-0 after:left-1/2 after:h-full after:w-[1.5px] after:-translate-x-1/2 after:bg-fg-2 after:transition-transform after:duration-[var(--x-base)] group-open:after:scale-y-0"
              />
            </summary>
            <div className="max-w-[62ch] pb-6 text-base leading-relaxed text-fg-2">{item.a}</div>
          </details>
        ))}
      </div>
    </section>
  );
}
