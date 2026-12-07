'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { Button, Card, Skeleton } from '@x1991/ui';
import { apiGet } from '@/lib/client-api';

export interface UsageCardProps {
  orgSlug: string;
  projectSlug: string;
  flagKey: string;
  envKey: string;
  envName: string;
}

interface UsageDay {
  date: string;
  total: number;
  byVariation: Record<string, number>;
}

export interface FlagUsageData {
  environment: { key: string; name: string };
  days: UsageDay[];
  totals: { today: number; last7: number; lastN: number; byVariation: Record<string, number> };
  lastEvaluatedDate: string | null;
  variations: Array<{ key: string; name: string }>;
}

const DAYS = 30;
const CHART_HEIGHT = 72;
const TELEMETRY_DOCS = '/docs/sdk-javascript';

export const usageUrl = (org: string, project: string, flag: string, env: string, days = DAYS) =>
  `/api/orgs/${org}/projects/${project}/flags/${encodeURIComponent(flag)}/usage?env=${encodeURIComponent(env)}&days=${days}`;

const numberFormat = new Intl.NumberFormat('en-US');
const fmt = (n: number) => numberFormat.format(n);

/** "Dec 3", in UTC, since usage days are UTC days. */
function shortDate(date: string, withYear = false): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** "Today", "Yesterday" or "Dec 3", relative to the server's last day. */
function relativeDay(date: string, today: string): string {
  const diff = daysBetween(date, today);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return shortDate(date, date.slice(0, 4) !== today.slice(0, 4));
}

/** A share as people say it: "under 1%", "2.5%", "10%", "over 99%". */
export function percent(part: number, whole: number): string {
  if (whole <= 0) return '0%';
  const p = (part / whole) * 100;
  if (p > 0 && p < 1) return 'under 1%';
  if (p > 99 && p < 100) return 'over 99%';
  if (p < 10) return `${Number(p.toFixed(1))}%`;
  return `${Math.round(p)}%`;
}

/** The variation drawn in ink and named in the headline: "on", else the first that isn't "off". */
export function highlightVariation(variations: Array<{ key: string }>): string | null {
  return (variations.find((v) => v.key === 'on') ?? variations.find((v) => v.key !== 'off') ?? variations[0])?.key ?? null;
}

const Key = ({ children }: { children: ReactNode }) => <span className="font-mono text-[0.95em]">{children}</span>;

function shareSentence(byVariation: Record<string, number>, total: number, highlight: string | null, lead = ''): ReactNode {
  if (total <= 0) return null;
  const entries = Object.entries(byVariation).filter(([, n]) => n > 0);
  if (entries.length === 1) {
    const [only] = entries[0]!;
    return (
      <>
        {lead ? `${lead}, all ${fmt(total)} evaluations got ` : 'All of them got '}
        <Key>{only}</Key>.
      </>
    );
  }
  if (!highlight) return null;
  const share = percent(byVariation[highlight] ?? 0, total);
  return (
    <>
      {lead ? `${lead}, ${share} of ${fmt(total)} evaluations got ` : `${share[0]!.toUpperCase()}${share.slice(1)} got `}
      <Key>{highlight}</Key>.
    </>
  );
}

function Headline({ data, envLabel, highlight }: { data: FlagUsageData; envLabel: string; highlight: string | null }) {
  const { today, lastN } = data.totals;
  const todayRow = data.days[data.days.length - 1];
  if (today > 0 && todayRow) {
    const times = today === 1 ? 'once' : today === 2 ? 'twice' : `${fmt(today)} times`;
    return (
      <>
        Evaluated {times} today in {envLabel}. {shareSentence(todayRow.byVariation, today, highlight)}
      </>
    );
  }
  return (
    <>
      Not evaluated yet today in {envLabel}.{' '}
      {shareSentence(data.totals.byVariation, lastN, highlight, `Over the last ${data.days.length} days`)}
    </>
  );
}

function Chart({ days, highlight, liveKeys }: { days: UsageDay[]; highlight: string | null; liveKeys: string[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const readoutId = useId();

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const n = days.length;
  const peak = Math.max(0, ...days.map((d) => d.total));
  const max = Math.max(1, peak);
  const gap = n > 0 && width / n > 8 ? 2 : 1;
  const barWidth = n > 0 ? Math.max(1, (width - gap * (n - 1)) / n) : 0;
  const today = days[n - 1]?.date ?? '';
  // Ink variation at the bottom, everything else stacked above it in the muted tone.
  const order = (day: UsageDay) => {
    const keys = Object.keys(day.byVariation).filter((k) => (day.byVariation[k] ?? 0) > 0);
    return keys.sort((a, b) => (a === highlight ? -1 : b === highlight ? 1 : liveKeys.indexOf(a) - liveKeys.indexOf(b)));
  };

  const indexAt = (clientX: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || n === 0) return null;
    return Math.min(n - 1, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * n)));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const current = active ?? n - 1;
    const next =
      e.key === 'ArrowLeft' ? current - 1 : e.key === 'ArrowRight' ? current + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (next === null) return;
    e.preventDefault();
    setActive(Math.min(n - 1, Math.max(0, next)));
  };

  const day = active !== null ? days[active] : undefined;

  return (
    <div className="mt-3">
      <div id={readoutId} aria-live="polite" className="mb-1.5 flex h-4 items-baseline justify-between gap-2 text-2xs text-fg-3">
        {day ? (
          <>
            <span className="truncate text-fg-2">{relativeDay(day.date, today)}</span>
            <span className="shrink-0 tabular-nums text-fg">
              {day.total === 0
                ? 'No evaluations'
                : `${fmt(day.total)} ${day.total === 1 ? 'evaluation' : 'evaluations'}${
                    highlight && day.total > 0 ? ` · ${percent(day.byVariation[highlight] ?? 0, day.total)} ${highlight}` : ''
                  }`}
            </span>
          </>
        ) : (
          <>
            <span className="truncate">Evaluations per day</span>
            <span className="shrink-0 tabular-nums">Peak {fmt(peak)}</span>
          </>
        )}
      </div>
      <div
        ref={wrapRef}
        tabIndex={0}
        role="group"
        aria-label={`Daily evaluations for the last ${n} days. Use the arrow keys to read each day.`}
        aria-describedby={readoutId}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((a) => a ?? n - 1)}
        onBlur={() => setActive(null)}
        onPointerMove={(e) => setActive(indexAt(e.clientX))}
        onPointerLeave={() => {
          if (document.activeElement !== wrapRef.current) setActive(null);
        }}
        className="relative cursor-default rounded-[var(--x-radius-sm)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--x-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--x-raised)]"
        style={{ height: CHART_HEIGHT }}
      >
        {width > 0 ? (
          <svg width={width} height={CHART_HEIGHT} aria-hidden="true" className="block overflow-visible">
            {days.map((d, i) => {
              const x = i * (barWidth + gap);
              const isActive = active === i;
              const dim = active !== null && !isActive;
              if (d.total === 0) {
                return (
                  <g key={d.date}>
                    {isActive ? <rect x={x} y={0} width={barWidth} height={CHART_HEIGHT} fill="var(--x-hover)" /> : null}
                    <rect x={x} y={CHART_HEIGHT - 1} width={barWidth} height={1} fill="var(--x-line-strong)" />
                  </g>
                );
              }
              const full = Math.max(2, (d.total / max) * CHART_HEIGHT);
              let y = CHART_HEIGHT;
              const keys = order(d);
              return (
                <g key={d.date} opacity={dim ? 0.45 : 1}>
                  {isActive ? <rect x={x} y={0} width={barWidth} height={CHART_HEIGHT} fill="var(--x-hover)" /> : null}
                  {keys.map((k, j) => {
                    const h = Math.max(1, (full * (d.byVariation[k] ?? 0)) / d.total);
                    // A one-pixel break between stacked segments keeps them apart.
                    const segment = j < keys.length - 1 && h > 2 ? h - 1 : h;
                    y -= h;
                    return (
                      <rect
                        key={k}
                        x={x}
                        y={y + (h - segment)}
                        width={barWidth}
                        height={segment}
                        fill={k === highlight ? 'var(--x-fg)' : 'color-mix(in srgb, var(--x-fg) 30%, transparent)'}
                      />
                    );
                  })}
                </g>
              );
            })}
          </svg>
        ) : null}
      </div>
      <div className="mt-1 flex justify-between text-2xs text-fg-3" aria-hidden="true">
        <span>{n > 0 ? shortDate(days[0]!.date) : ''}</span>
        <span>Today</span>
      </div>

      <table className="sr-only">
        <caption>Evaluations per day, UTC</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Total</th>
            {liveKeys.map((k) => (
              <th key={k} scope="col">
                {k}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.date}>
              <th scope="row">{shortDate(d.date, true)}</th>
              <td>{fmt(d.total)}</td>
              {liveKeys.map((k) => (
                <td key={k}>{fmt(d.byVariation[k] ?? 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Legend({ highlight, muted }: { highlight: string | null; muted: string[] }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-fg-2">
      {highlight ? (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2 w-2 rounded-[2px] bg-fg" />
          <Key>{highlight}</Key>
        </span>
      ) : null}
      {muted.length > 0 ? (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[2px] bg-[color-mix(in_srgb,var(--x-fg)_30%,transparent)]" />
          <span className="truncate">
            <Key>{muted.join(', ')}</Key>
          </span>
        </span>
      ) : null}
    </div>
  );
}

function Shell({ children, envName, busy }: { children: ReactNode; envName: string; busy?: boolean }) {
  const titleId = useId();
  return (
    <Card className="min-w-0 p-4" aria-labelledby={titleId} aria-busy={busy || undefined} role="region">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id={titleId} className="text-sm font-medium text-fg">
          Usage
        </h3>
        <span className="truncate text-2xs text-fg-3">
          {envName} · last {DAYS} days
        </span>
      </div>
      {children}
      <p className="mt-3 border-t border-line pt-2.5 text-2xs leading-relaxed text-fg-3">
        Counts come from SDK telemetry: flag key, variation and a number per day. They contain no user data.
      </p>
    </Card>
  );
}

export function UsageCard({ orgSlug, projectSlug, flagKey, envKey, envName }: UsageCardProps) {
  const url = usageUrl(orgSlug, projectSlug, flagKey, envKey);
  const [state, setState] = useState<{ url: string; data?: FlagUsageData; error?: string } | null>(null);
  const envLabel = envKey === 'all' ? 'all environments' : envName;

  const load = useCallback(() => {
    let cancelled = false;
    setState((s) => (s?.url === url ? { url, data: s.data } : null));
    apiGet<FlagUsageData>(url, 30_000)
      .then((data) => {
        if (!cancelled) setState({ url, data });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ url, error: err instanceof Error ? err.message : 'Could not load usage' });
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => load(), [load]);

  const current = state?.url === url ? state : null;

  if (current?.error && !current.data) {
    return (
      <Shell envName={envName}>
        <p className="mt-2 text-sm text-fg-2">Could not load usage. {current.error}</p>
        <Button size="sm" variant="secondary" className="mt-3" onClick={() => load()}>
          Try again
        </Button>
      </Shell>
    );
  }

  const data = current?.data;
  if (!data) {
    return (
      <Shell envName={envName} busy>
        <span className="sr-only">Loading usage</span>
        <Skeleton className="mt-2.5 h-3.5 w-full" />
        <Skeleton className="mt-1.5 h-3.5 w-2/3" />
        <Skeleton className="mt-[22px] h-[72px] w-full" />
        <div className="mt-4 grid grid-cols-2 gap-3">
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
        </div>
      </Shell>
    );
  }

  const liveKeys = data.variations.map((v) => v.key);
  const highlight = highlightVariation(data.variations);
  const seen = new Set(Object.entries(data.totals.byVariation).filter(([, n]) => n > 0).map(([k]) => k));
  const muted = [...liveKeys.filter((k) => k !== highlight), ...[...seen].filter((k) => !liveKeys.includes(k))];
  const today = data.days[data.days.length - 1]?.date ?? '';

  if (data.totals.lastN === 0) {
    return (
      <Shell envName={envName}>
        {data.lastEvaluatedDate ? (
          <p className="mt-2 text-sm leading-relaxed text-fg">
            No evaluations in {envLabel} in the last {data.days.length} days. Last evaluated on{' '}
            {shortDate(data.lastEvaluatedDate, true)}. If no code reads this flag any more, it may be ready to clean up.
          </p>
        ) : (
          <p className="mt-2 text-sm leading-relaxed text-fg-2">
            No evaluations recorded in {envLabel} yet. Usage appears here a few minutes after your app’s SDK sends its first
            batch.{' '}
            <Link href={TELEMETRY_DOCS} className="text-fg underline underline-offset-2 hover:no-underline">
              How telemetry works
            </Link>
          </p>
        )}
      </Shell>
    );
  }

  return (
    <Shell envName={envName}>
      <p className="mt-2 text-sm leading-relaxed text-fg">
        <Headline data={data} envLabel={envLabel} highlight={highlight} />
      </p>
      <Chart days={data.days} highlight={highlight} liveKeys={[...liveKeys, ...[...seen].filter((k) => !liveKeys.includes(k))]} />
      <Legend highlight={highlight} muted={muted} />
      <dl className="mt-3 grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <dt className="text-2xs text-fg-3">Last 7 days</dt>
          <dd className="mt-0.5 text-base font-medium tabular-nums text-fg">{fmt(data.totals.last7)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-2xs text-fg-3">Last evaluated</dt>
          <dd className="mt-0.5 truncate text-base font-medium text-fg">
            {data.lastEvaluatedDate ? relativeDay(data.lastEvaluatedDate, today) : 'Never'}
          </dd>
        </div>
      </dl>
    </Shell>
  );
}

export default UsageCard;
