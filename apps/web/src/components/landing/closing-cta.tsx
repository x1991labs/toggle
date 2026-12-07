'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BigSwitch } from '@/components/landing/hero';

export function ClosingCta() {
  const [on, setOn] = useState(false);
  return (
    <section className="rounded-[var(--x-radius-lg)] border border-line bg-raised px-6 py-16 text-center shadow-[var(--x-shadow-sheet)] sm:py-20">
      <div className="flex flex-col items-center gap-3">
        <BigSwitch on={on} onChange={setOn} label="Turn the your-next-change flag on or off" />
        <span className="font-mono text-sm text-fg-2" aria-live="polite">
          your-next-change <span className={on ? 'text-accent' : 'text-fg-3'}>{on ? 'on' : 'off'}</span>
        </span>
      </div>
      <h2 className="mx-auto mt-8 max-w-[16ch] text-4xl leading-[1.05] font-semibold tracking-[-0.035em] text-fg sm:text-5xl">
        Try it on one change
      </h2>
      <p className="mx-auto mt-4 max-w-[48ch] text-md leading-relaxed text-fg-2">
        Pick something you’ve been putting off shipping and put it behind a flag. If Toggle doesn’t earn its place,
        taking it out again is a few lines of code.
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <Link href="/sign-up" className="site-btn site-btn-primary site-btn-lg">
          Start free
        </Link>
        <Link href="/docs/quickstart" className="site-btn site-btn-secondary site-btn-lg">
          Read the quickstart
        </Link>
      </div>
    </section>
  );
}
