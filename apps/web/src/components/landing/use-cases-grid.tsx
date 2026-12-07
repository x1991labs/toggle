'use client';

import { useState, type ReactNode } from 'react';
import { ArrowRight, Check, Lock, LockOpen } from 'lucide-react';
import { cn, Switch } from '@x1991/ui';

function Tile({
  visual,
  title,
  children,
  className,
}: {
  visual: ReactNode;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <article
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-[var(--x-radius-lg)] border border-line bg-raised shadow-[var(--x-shadow-sheet)]',
        className,
      )}
    >
      <div className="flex min-h-[13.5rem] flex-1 items-center border-b border-line bg-surface p-5 sm:p-6">{visual}</div>
      <div className="p-5 sm:p-6">
        <h3 className="text-md font-semibold text-fg">{title}</h3>
        <p className="mt-1.5 max-w-[52ch] text-base leading-relaxed text-fg-2">{children}</p>
      </div>
    </article>
  );
}

const STEPS = [
  { who: 'Your team', when: 'Mon' },
  { who: '5%', when: 'Tue' },
  { who: '25%', when: 'Today' },
  { who: 'Everyone', when: 'Next week' },
] as const;

function RolloutVisual() {
  const current = 2;
  return (
    <div className="w-full">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-mono text-sm text-fg">new-checkout</span>
        <span className="text-sm text-fg-2">
          <span className="font-semibold text-fg tabular">25%</span> of users
        </span>
      </div>
      <div className="relative mt-6 h-2 rounded-full bg-sunken">
        <div className="absolute inset-y-0 left-0 rounded-full bg-fg" style={{ width: `${(current / (STEPS.length - 1)) * 100}%` }} />
        {STEPS.map((step, i) => (
          <span
            key={step.who}
            className={cn(
              'absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2',
              i < current && 'border-fg bg-fg',
              i === current && 'h-5 w-5 border-raised bg-accent shadow-[0_0_0_3px_var(--x-accent-soft)]',
              i > current && 'border-line-strong bg-raised',
            )}
            style={{ left: `${(i / (STEPS.length - 1)) * 100}%` }}
          />
        ))}
      </div>
      <ol className="mt-4 grid grid-cols-4 text-sm">
        {STEPS.map((step, i) => (
          <li
            key={step.who}
            className={cn(
              'min-w-0',
              i === 0 && 'text-left',
              i > 0 && i < STEPS.length - 1 && 'text-center',
              i === STEPS.length - 1 && 'text-right',
            )}
          >
            <div className={cn('font-medium', i <= current ? 'text-fg' : 'text-fg-3')}>{step.who}</div>
            <div className={cn('text-xs', i === current ? 'text-accent' : 'text-fg-3')}>{step.when}</div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function KillSwitchVisual() {
  const [on, setOn] = useState(true);
  const [log, setLog] = useState<{ who: string; what: string; when: string }[]>([
    { who: 'Ada', what: 'raised the rollout to 25%', when: '2h ago' },
    { who: 'Milo', what: 'turned it on for the team', when: 'Mon' },
  ]);
  const flip = (next: boolean) => {
    setOn(next);
    setLog((l) => [{ who: 'You', what: next ? 'turned it back on' : 'turned it off', when: 'just now' }, ...l].slice(0, 3));
  };
  return (
    <div className="w-full">
      <div className="flex items-center justify-between gap-3 rounded-[var(--x-radius)] border border-line bg-raised px-3.5 py-3">
        <div className="min-w-0">
          <div className="font-mono text-sm text-fg">new-checkout</div>
          <div className="text-xs text-fg-2">Production</div>
        </div>
        <Switch checked={on} onCheckedChange={flip} size="lg" label="Turn new-checkout on or off in production" />
      </div>
      <ul className="mt-3 space-y-1.5 text-sm" aria-live="polite">
        {log.map((entry, i) => (
          <li key={`${entry.what}-${log.length - i}`} className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-fg-2">
              <span className="font-medium text-fg">{entry.who}</span> {entry.what}
            </span>
            <span className="shrink-0 text-xs text-fg-3">{entry.when}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TargetingVisual() {
  const rows = [
    { when: ['plan', 'is', '"pro"'], serve: 'On' },
    { when: ['app version', '≥', '2.4.0'], serve: 'On' },
    { when: ['everyone else'], serve: '10%' },
  ];
  return (
    <div className="w-full space-y-2">
      {rows.map((row, i) => (
        <div
          key={row.when.join(' ')}
          className="flex items-center justify-between gap-2 rounded-[var(--x-radius)] border border-line bg-raised px-3 py-2.5 text-sm"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="text-fg-3">{i === rows.length - 1 ? 'Then' : i === 0 ? 'If' : 'Or if'}</span>
            {row.when.map((part, j) => (
              <span key={part} className={j === 1 ? 'text-fg-3' : 'font-mono text-[13px] text-fg'}>
                {part}
              </span>
            ))}
          </div>
          <span
            className={cn(
              'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
              row.serve === 'On' ? 'bg-fg text-bg' : 'border border-line-strong text-fg',
            )}
          >
            {row.serve}
          </span>
        </div>
      ))}
    </div>
  );
}

function DataVisual() {
  return (
    <div className="grid w-full items-center gap-4 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,0.8fr)]">
      <div className="rounded-[var(--x-radius)] border border-line bg-raised p-4">
        <div className="text-xs font-medium text-fg-2">Your server</div>
        <pre className="mt-2 font-mono text-[13px] leading-[1.7] text-fg">
          {`{ key: 'user_042',
  email: 'maya@acme.cloud',
  plan: 'pro' }`}
        </pre>
        <div className="mt-2 flex items-center gap-1.5 text-xs text-ok">
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          Checked here, in memory
        </div>
      </div>
      <div className="flex items-center justify-center gap-2 text-xs text-fg-3 sm:flex-col">
        <span>counts only</span>
        <ArrowRight className="h-4 w-4 rotate-90 sm:rotate-0" aria-hidden="true" />
      </div>
      <div className="rounded-[var(--x-radius)] border border-dashed border-line-strong p-4">
        <div className="text-xs font-medium text-fg-2">What Toggle receives</div>
        <div className="mt-2 space-y-1 font-mono text-[13px] text-fg">
          <div className="flex justify-between gap-3">
            <span>new-checkout on</span>
            <span className="tabular text-fg-2">1,204</span>
          </div>
          <div className="flex justify-between gap-3">
            <span>new-checkout off</span>
            <span className="tabular text-fg-2">3,571</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function LockedVisual() {
  const envs = [
    { name: 'Development', locked: false },
    { name: 'Staging', locked: false },
    { name: 'Production', locked: true },
  ];
  return (
    <ul className="w-full divide-y divide-line rounded-[var(--x-radius)] border border-line bg-raised text-sm">
      {envs.map((env) => (
        <li key={env.name} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
          <span className={env.locked ? 'font-medium text-fg' : 'text-fg-2'}>{env.name}</span>
          {env.locked ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-fg">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Admins only
            </span>
          ) : (
            <LockOpen className="h-3.5 w-3.5 text-fg-3" aria-label="Anyone on the team" />
          )}
        </li>
      ))}
    </ul>
  );
}

function TypedVisual() {
  const rows = [
    { key: 'new-checkout', value: 'true' },
    { key: 'cta-copy', value: '"Pay now"' },
    { key: 'rate-limit', value: '120' },
    { key: 'ui-config', value: "{ density: 'compact' }" },
  ];
  return (
    <ul className="w-full space-y-1.5 font-mono text-[13px]">
      {rows.map((row) => (
        <li key={row.key} className="flex items-center justify-between gap-3 rounded-[var(--x-radius-sm)] bg-raised px-3 py-2 ring-1 ring-line">
          <span className="text-fg-2">{row.key}</span>
          <span className="truncate text-fg">{row.value}</span>
        </li>
      ))}
    </ul>
  );
}

const HISTORY = [
  { who: 'Maya', what: 'turned off new-checkout', when: '2 min ago' },
  { who: 'Sam', what: 'moved new-checkout to 25%', when: '1 h ago' },
  { who: 'Maya', what: 'added Pro accounts to search-v2', when: 'Yesterday' },
] as const;

function HistoryVisual() {
  return (
    <ul className="w-full divide-y divide-line rounded-[var(--x-radius)] bg-raised text-sm ring-1 ring-line">
      {HISTORY.map((row) => (
        <li key={row.what} className="flex items-baseline justify-between gap-3 px-3 py-2">
          <span className="min-w-0 truncate text-fg-2">
            <span className="font-medium text-fg">{row.who}</span> {row.what}
          </span>
          <span className="shrink-0 text-xs text-fg-3">{row.when}</span>
        </li>
      ))}
    </ul>
  );
}

export function UseCasesGrid() {
  return (
    <section className="space-y-10">
      <h2 className="max-w-[34ch] text-3xl leading-[1.12] font-semibold tracking-[-0.025em] text-fg">
        What you’ll use it for.{' '}
        <span className="text-fg-3">
          The unglamorous parts of shipping: going slowly, backing out fast and knowing who changed what.
        </span>
      </h2>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        <Tile title="Rolling out slowly" visual={<RolloutVisual />} className="md:col-span-2">
          Start with your own team, then a few percent of users, then everyone. Each user keeps the same bucket, so
          nobody flips between versions when they refresh.
        </Tile>

        <Tile title="Turning things off" visual={<KillSwitchVisual />}>
          When the new thing misbehaves, switch it off. No revert, no waiting on CI, no redeploy at the worst possible
          moment.
        </Tile>

        <Tile title="Choosing who sees it" visual={<TargetingVisual />}>
          Pro accounts first, or anyone on app version 2.4.0 and up. Rules read the attributes you already send.
        </Tile>

        <Tile title="Keeping user data at home" visual={<DataVisual />} className="md:col-span-2">
          The SDK downloads your rules and checks flags in memory, inside your app. Emails and user IDs stay on your
          servers; we only see how many times each variation was served.
        </Tile>

        <Tile title="Locking production" visual={<LockedVisual />}>
          Anyone can try things in development. Only admins can change what real users see.
        </Tile>

        <Tile title="More than on and off" visual={<TypedVisual />}>
          Flags can hand back text, numbers or JSON, so copy and limits can change without a deploy.
        </Tile>

        <Tile title="Knowing who changed what" visual={<HistoryVisual />} className="md:col-span-2 lg:col-span-1">
          Every change is in the audit log with who made it and when, so the 2 a.m. question has an answer.
        </Tile>
      </div>
    </section>
  );
}
