'use client';

import Link from 'next/link';
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Check, Copy } from 'lucide-react';
import { useToast } from '@x1991/ui';
import { DEFAULT_DEMO_STATE, HeroLiveApp, type DemoState } from '@/components/landing/hero-live-app';
import { SITE } from '@/lib/site';

const INSTALL = 'npm i @x1991/toggle-sdk';
const AGENT_PROMPT = `Fetch and follow the instructions at ${SITE.url}/setup.md to set up Toggle feature flags in this project.`;

function useCopy() {
  const toast = useToast();
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (id: string, value: string, label: string) => {
    void navigator.clipboard?.writeText(value);
    setCopied(id);
    toast(`${label} copied`);
    setTimeout(() => setCopied((c) => (c === id ? null : c)), 1600);
  };
  return { copied, copy };
}

/** The big switch: the logo, made real. Used by the closing call to action. */
export function BigSwitch({
  on,
  onChange,
  label = 'Turn the new-checkout flag on or off',
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-16 w-[7.5rem] shrink-0 cursor-pointer rounded-full border-2 transition-colors duration-[var(--x-base)] ${
        on ? 'border-fg bg-fg' : 'border-line-strong bg-sunken'
      }`}
    >
      <span
        className={`absolute top-1/2 left-1.5 h-[3.25rem] w-[3.25rem] -translate-y-1/2 rounded-full shadow-[0_2px_6px_rgb(0_0_0/0.25)] transition-[transform,background-color] duration-[var(--x-base)] ease-[cubic-bezier(0.3,1.35,0.5,1)] ${
          on ? 'translate-x-[calc(3.5rem-4px)] bg-accent' : 'translate-x-0 bg-fg-2'
        }`}
      />
    </button>
  );
}

/*
 * The rollout track: the logo's switch stretched into the path a release takes.
 * Stops sit at even spacing; between the percentage stops the knob moves continuously.
 */
const STOP_COUNT = 7;
const STEP = 1 / (STOP_COUNT - 1);
const PCT_STOPS = [1, 10, 25, 50, 100] as const;

function phraseFor(s: DemoState): string {
  if (s.killed) return 'nobody right now.';
  if (!s.on) return 'nobody yet.';
  if (s.audience === 'internal') return 'your team.';
  if (s.audience === 'pro') return 'Pro accounts.';
  if (s.pct <= 0) return 'nobody yet.';
  if (s.pct >= 100) return 'everyone.';
  if (s.pct === 50) return 'half your users.';
  return `${s.pct}% of users.`;
}

function detailFor(s: DemoState): string {
  if (s.killed) return 'The kill switch is on, so everyone gets the old checkout.';
  if (!s.on) return 'Merged and deployed, switched off. Nobody sees it.';
  if (s.audience === 'internal') return 'Only people on your team get the new checkout.';
  if (s.audience === 'pro') return 'Accounts on the Pro plan get it; everyone else keeps the old one.';
  if (s.pct >= 100) return 'Everyone gets the new checkout. Time to delete the flag.';
  return `${s.pct} in every 100 people get the new checkout, and nobody flips back when they refresh.`;
}

function positionOf(s: DemoState): number {
  if (s.killed || !s.on) return 0;
  if (s.audience !== 'everyone') return STEP;
  const pct = Math.min(100, Math.max(0, s.pct));
  if (pct <= PCT_STOPS[0]) return 2 * STEP;
  for (let i = 0; i < PCT_STOPS.length - 1; i++) {
    const lo = PCT_STOPS[i]!;
    const hi = PCT_STOPS[i + 1]!;
    if (pct <= hi) return (2 + i + (pct - lo) / (hi - lo)) * STEP;
  }
  return 1;
}

function stateAt(f: number, current: DemoState): DemoState {
  const base = { ...current, killed: false };
  if (f < STEP / 2) return { ...base, on: false };
  if (f < STEP * 1.5) return { ...base, on: true, audience: current.audience === 'pro' ? 'pro' : 'internal' };
  const seg = Math.min(PCT_STOPS.length - 2, Math.max(0, Math.floor(f / STEP) - 2));
  const lo = PCT_STOPS[seg]!;
  const hi = PCT_STOPS[seg + 1]!;
  const t = Math.min(1, Math.max(0, f / STEP - 2 - seg));
  return { ...base, on: true, audience: 'everyone', pct: Math.round(lo + t * (hi - lo)) };
}


function stateForStop(i: number, current: DemoState): DemoState {
  if (i <= 0) return { ...current, on: false, killed: false };
  if (i === 1) return { ...current, on: true, killed: false, audience: 'internal' };
  return { ...current, on: true, killed: false, audience: 'everyone', pct: PCT_STOPS[Math.min(i - 2, PCT_STOPS.length - 1)]! };
}

function RolloutTrack({ state, onChange }: { state: DemoState; onChange: (next: DemoState) => void }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const f = positionOf(state);
  const live = f > 0;

  const fromPointer = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      const knob = parseFloat(css.getPropertyValue('--knob')) || 50;
      const pad = parseFloat(css.getPropertyValue('--pad')) || 5;
      const usable = rect.width - 4 - 2 * pad - knob;
      const x = clientX - rect.left - 2 - pad - knob / 2;
      onChange(stateAt(Math.min(1, Math.max(0, x / usable)), state));
    },
    [onChange, state],
  );

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    fromPointer(e.clientX);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging) fromPointer(e.clientX);
  };
  const endDrag = () => setDragging(false);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const exact = Math.abs(f / STEP - Math.round(f / STEP)) < 1e-6;
    const k = exact ? Math.round(f / STEP) : Math.floor(f / STEP);
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(STOP_COUNT - 1, k + 1);
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(0, exact ? k - 1 : k);
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = STOP_COUNT - 1;
    if (next === null) return;
    e.preventDefault();
    onChange(stateForStop(next, state));
  };

  const labels = ['Off', state.audience === 'pro' ? 'Pro' : 'Team', '1%', '10%', '25%', '50%', 'All'];
  const ease = dragging ? 'transition-none' : 'transition-[left,width,background-color] duration-[var(--x-base)] ease-[cubic-bezier(0.3,1.2,0.5,1)]';

  return (
    <div>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Who gets new-checkout"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(f * 100)}
        aria-valuetext={phraseFor(state).replace(/\.$/, '')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
        className={`relative h-[52px] cursor-grab touch-none rounded-full border-2 select-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-fg active:cursor-grabbing sm:h-[64px] ${
          live ? 'border-fg bg-sunken' : 'border-line-strong bg-sunken'
        }`}
        style={{ ['--f' as string]: f }}
      >
        {/* Ink fills the track up to the knob, like the logo's track when it is on. */}
        <span
          aria-hidden="true"
          className={`absolute inset-y-0 left-0 rounded-full bg-fg ${ease}`}
          style={{ width: live ? `calc(var(--knob) + 2 * var(--pad) + var(--f) * (100% - 2 * var(--pad) - var(--knob)))` : '0px' }}
        />
        {Array.from({ length: STOP_COUNT }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className={`pointer-events-none absolute top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${
              i * STEP <= f ? 'bg-bg/50' : 'bg-fg-3/40'
            }`}
            style={{ left: `calc(var(--pad) + var(--knob) / 2 + ${i * STEP} * (100% - 2 * var(--pad) - var(--knob)))` }}
          />
        ))}
        <span
          aria-hidden="true"
          className={`absolute top-1/2 h-[var(--knob)] w-[var(--knob)] -translate-y-1/2 rounded-full shadow-[0_2px_6px_rgb(0_0_0/0.25)] ${ease} ${
            live ? 'bg-accent' : 'bg-fg-2'
          }`}
          style={{ left: `calc(var(--pad) + var(--f) * (100% - 2 * var(--pad) - var(--knob)))` }}
        />
      </div>
      <div className="relative mt-2.5 h-5 text-xs sm:text-sm" aria-hidden="true">
        {labels.map((label, i) => {
          const active = Math.abs(f - i * STEP) < 0.001;
          return (
            <button
              key={i}
              type="button"
              tabIndex={-1}
              onClick={() => onChange(stateForStop(i, state))}
              className={`absolute top-0 -translate-x-1/2 whitespace-nowrap tabular transition-colors ${
                active ? 'font-medium text-fg' : 'text-fg-3 hover:text-fg-2'
              } ${i === 0 ? 'translate-x-0' : ''} ${i === STOP_COUNT - 1 ? '-translate-x-full' : ''}`}
              style={{
                left:
                  i === 0
                    ? '0px'
                    : i === STOP_COUNT - 1
                      ? '100%'
                      : `calc(2px + var(--pad) + var(--knob) / 2 + ${i * STEP} * (100% - 4px - 2 * var(--pad) - var(--knob)))`,
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Hero() {
  const [demo, setDemo] = useState<DemoState>(DEFAULT_DEMO_STATE);
  const { copied, copy } = useCopy();

  return (
    <section className="site-wrap pt-10 text-center sm:pt-16">
      <button
        type="button"
        onClick={() => copy('prompt', AGENT_PROMPT, 'Setup prompt')}
        className="group inline-flex max-w-full items-center gap-2.5 rounded-full border border-line bg-raised py-1 pr-3 pl-1 text-sm text-fg-2 shadow-[var(--x-shadow-sheet)] transition-colors hover:border-line-strong hover:text-fg"
      >
        <span className="shrink-0 rounded-full bg-fg px-2 py-0.5 text-xs font-medium whitespace-nowrap text-bg">Coding agent?</span>
        <span className="truncate">Copy one prompt and your agent sets up Toggle</span>
        {copied === 'prompt' ? (
          <Check className="h-3.5 w-3.5 shrink-0 text-ok" aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5 shrink-0 text-fg-3 group-hover:text-fg" aria-hidden="true" />
        )}
      </button>

      <h1 className="mx-auto mt-7 text-[2.75rem] leading-[0.98] font-semibold tracking-[-0.045em] text-fg sm:text-6xl lg:text-[6.75rem]">
        <span className="block">Turn it on for</span>
        <span className="block tabular" aria-live="polite">
          {phraseFor(demo)}
        </span>
      </h1>

      <div className="mx-auto mt-9 max-w-5xl text-left [--knob:38px] [--pad:5px] sm:mt-11 sm:[--knob:50px]">
        <RolloutTrack state={demo} onChange={setDemo} />
        <p className="mt-4 text-center text-sm text-fg-2">
          <span className="font-mono text-fg">new-checkout</span>
          <span className="text-fg-3"> · </span>
          {detailFor(demo)}
        </p>
      </div>

      <div className="mx-auto mt-12 flex max-w-2xl flex-col items-center gap-7">
        <p className="max-w-[56ch] text-lg leading-[1.55] text-pretty text-fg-2">
          Toggle is feature flags for changes you’re not sure about yet. Merge with the flag off, try it on your team,
          then drag it up. If something breaks, drag it back to zero and finish your coffee.
        </p>
        <div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link href="/sign-up" className="site-btn site-btn-primary site-btn-lg">
              Start free
            </Link>
            <button
              type="button"
              onClick={() => copy('install', INSTALL, 'Install command')}
              className="site-btn site-btn-secondary site-btn-lg gap-3 font-mono text-[13px]"
              aria-label={`Copy the install command: ${INSTALL}`}
            >
              <span>
                <span className="text-fg-3 select-none">$ </span>
                {INSTALL}
              </span>
              {copied === 'install' ? (
                <Check className="h-3.5 w-3.5 text-ok" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-fg-3" aria-hidden="true" />
              )}
            </button>
          </div>
          <p className="mt-3 text-sm text-fg-3">
            Free for one project and up to 10 flags. Open source,{' '}
            <a href={SITE.github} target="_blank" rel="noreferrer" className="x-link text-fg-2">
              code on GitHub
            </a>
            .
          </p>
        </div>
      </div>

      <div className="mt-14 text-left">
        <HeroLiveApp state={demo} onStateChange={setDemo} />
        <p className="mx-auto mt-3 max-w-[70ch] text-center text-sm text-fg-2">
          The track above and this panel are the same flag, running the SDK’s bucketing code in your browser.
        </p>
      </div>
    </section>
  );
}
