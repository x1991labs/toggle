'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu, Monitor, Moon, Sun, X } from 'lucide-react';
import { cn, useTheme } from '@x1991/ui';
import { SITE } from '@/lib/site';

/** The logo: a dial three-quarters of the way round, with the knob where the rollout stops. */
export function LogoDial({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.6" stroke="var(--x-fg)" strokeOpacity="0.2" strokeWidth="2.4" />
      <path d="M8 2.4 A5.6 5.6 0 1 1 2.4 8" stroke="var(--x-fg)" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="2.4" cy="8" r="2.4" fill="var(--x-accent)" />
    </svg>
  );
}

export function BrandMark() {
  return (
    <span className="inline-flex items-center gap-2 font-[family-name:var(--font-display)] text-md font-semibold tracking-tight text-fg">
      <LogoDial size={20} />
      <span>Toggle</span>
    </span>
  );
}

export function SiteHeader() {
  const pathname = usePathname();
  const { choice, cycle } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);

  const nav = [
    { href: '/demo', label: 'Sandbox' },
    { href: '/docs', label: 'Docs' },
    { href: '/pricing', label: 'Pricing' },
  ];

  const ThemeIcon = choice === 'light' ? Sun : choice === 'dark' ? Moon : Monitor;

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-bg/95 backdrop-blur-sm">
      <div className="site-wrap flex h-14 items-center justify-between gap-3">
        <div className="flex items-center gap-7">
          <Link href="/" onClick={() => setMenuOpen(false)} className="text-md">
            <BrandMark />
          </Link>
          <nav className="hidden items-center gap-1 sm:flex" aria-label="Primary">
            {nav.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'rounded-[var(--x-radius)] px-3 py-1.5 text-sm font-medium transition-colors hover:text-fg',
                    active ? 'text-fg' : 'text-fg-2',
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={cycle}
            title={`Theme: ${choice}`}
            aria-label={`Switch theme (current: ${choice})`}
            className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--x-radius)] text-fg-2 transition-colors hover:bg-hover hover:text-fg"
          >
            <ThemeIcon className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Theme: {choice}</span>
          </button>

          <a
            href={SITE.github}
            target="_blank"
            rel="noreferrer"
            className="hidden rounded-[var(--x-radius)] px-3 py-1.5 text-sm font-medium text-fg-2 transition-colors hover:text-fg md:inline-flex"
          >
            GitHub
          </a>
          <Link
            href="/sign-in"
            className="hidden rounded-[var(--x-radius)] px-3 py-1.5 text-sm font-medium text-fg-2 transition-colors hover:text-fg sm:inline-flex"
          >
            Sign in
          </Link>
          <Link href="/sign-up" className="site-btn site-btn-primary site-btn-sm">
            Start free
          </Link>

          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--x-radius)] text-fg-2 hover:bg-hover hover:text-fg sm:hidden"
          >
            {menuOpen ? <X className="h-4 w-4" aria-hidden="true" /> : <Menu className="h-4 w-4" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {menuOpen ? (
        <div className="border-t border-line bg-bg sm:hidden">
          <nav className="site-wrap flex flex-col gap-1 py-3" aria-label="Mobile navigation">
            {nav.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMenuOpen(false)}
                  aria-current={active ? 'page' : undefined}
                  className={cn('rounded-[var(--x-radius)] px-3 py-2 text-base font-medium', active ? 'bg-selected text-fg' : 'text-fg-2')}
                >
                  {item.label}
                </Link>
              );
            })}
            <a
              href={SITE.github}
              target="_blank"
              rel="noreferrer"
              onClick={() => setMenuOpen(false)}
              className="rounded-[var(--x-radius)] px-3 py-2 text-base font-medium text-fg-2"
            >
              GitHub
            </a>
            <div className="mt-2 grid grid-cols-2 gap-2 border-t border-line pt-3">
              <Link
                href="/sign-in"
                onClick={() => setMenuOpen(false)}
                className="site-btn site-btn-secondary site-btn-sm w-full"
              >
                Sign in
              </Link>
              <Link
                href="/sign-up"
                onClick={() => setMenuOpen(false)}
                className="site-btn site-btn-primary site-btn-sm w-full"
              >
                Start free
              </Link>
            </div>
          </nav>
        </div>
      ) : null}
    </header>
  );
}

const FOOTER_COLUMNS = [
  {
    title: 'Product',
    links: [
      { href: '/demo', label: 'Sandbox' },
      { href: '/pricing', label: 'Pricing' },
      { href: '/sign-up', label: 'Start free' },
      { href: '/sign-in', label: 'Sign in' },
    ],
  },
  {
    title: 'Developers',
    links: [
      { href: '/docs/quickstart', label: 'Quickstart' },
      { href: '/docs/sdk-javascript', label: 'JavaScript SDK' },
      { href: '/docs/sdk-react', label: 'React' },
      { href: '/docs/openfeature', label: 'OpenFeature' },
      { href: '/docs/rest-api', label: 'REST API' },
      { href: 'https://github.com/x1991labs/toggle', label: 'Source on GitHub', external: true },
    ],
  },
  {
    title: 'Guides',
    links: [
      { href: '/guides/feature-flags-nextjs-app-router', label: 'Next.js App Router' },
      { href: '/guides/feature-flags-cloudflare-workers', label: 'Cloudflare Workers' },
      { href: '/guides/percentage-rollout', label: 'Percentage rollouts' },
      { href: '/guides/kill-switch', label: 'Kill switches' },
      { href: '/guides/remove-old-feature-flags', label: 'Removing old flags' },
      { href: '/guides', label: 'All guides' },
    ],
  },
  {
    title: 'For agents',
    links: [
      { href: '/docs/ai-agents', label: 'Agent setup' },
      { href: '/setup.md', label: 'setup.md', mono: true },
      { href: '/SKILL.md', label: 'SKILL.md', mono: true },
      { href: '/llms.txt', label: 'llms.txt', mono: true },
    ],
  },
  {
    title: 'Compare',
    links: [
      { href: '/compare/launchdarkly', label: 'vs LaunchDarkly' },
      { href: '/compare/unleash', label: 'vs Unleash' },
      { href: '/compare/flagsmith', label: 'vs Flagsmith' },
      { href: '/compare/posthog', label: 'vs PostHog' },
      { href: '/compare', label: 'All comparisons' },
    ],
  },
  {
    title: 'Trust',
    links: [
      { href: '/docs/security', label: 'Security and data' },
      { href: '/docs/self-hosting', label: 'Running it yourself' },
      { href: 'https://status.x1991labs.com', label: 'Status', external: true },
    ],
  },
] as const;

export function SiteFooter() {
  return (
    <footer className="border-t border-line bg-bg">
      <div className="site-wrap grid gap-10 py-14 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-[minmax(0,1.4fr)_repeat(6,minmax(0,1fr))]">
        <div className="max-w-[28ch] space-y-3 sm:col-span-2 md:col-span-3 lg:col-span-1">
          <BrandMark />
          <p className="text-sm leading-relaxed text-fg-2">
            Feature flags for small teams. Made by{' '}
            <a href="https://x1991labs.com" target="_blank" rel="noreferrer" className="x-link text-fg">
              x1991 Labs
            </a>
            .
          </p>
        </div>
        {FOOTER_COLUMNS.map((col) => (
          <nav key={col.title} aria-label={col.title} className="space-y-3 text-sm">
            <h2 className="font-[family-name:var(--font-sans)] text-sm font-medium text-fg">{col.title}</h2>
            <ul className="space-y-2">
              {col.links.map((link) => {
                const cls = cn('text-fg-2 transition-colors hover:text-fg', 'mono' in link && link.mono && 'font-mono text-[13px]');
                return (
                  <li key={link.href}>
                    {'external' in link && link.external ? (
                      <a href={link.href} target="_blank" rel="noreferrer" className={cls}>
                        {link.label}
                      </a>
                    ) : link.href.endsWith('.md') || link.href.endsWith('.txt') ? (
                      <a href={link.href} className={cls}>
                        {link.label}
                      </a>
                    ) : (
                      <Link href={link.href} className={cls}>
                        {link.label}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
        ))}
      </div>
    </footer>
  );
}
