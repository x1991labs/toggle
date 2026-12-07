'use client';

import { useMemo, useState } from 'react';
import * as Slider from '@radix-ui/react-slider';
import { computeBucket } from '@x1991/toggle-engine';
import { ArrowLeftRight, CheckCircle2, CreditCard, Lock, ShieldAlert, Zap } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { StatusDot, Switch } from '@x1991/ui';

type AudienceRule = 'everyone' | 'pro' | 'internal';

interface DemoViewer {
  id: string;
  name: string;
  plan: 'Pro' | 'Free';
  isInternal: boolean;
}

const VIEWERS: DemoViewer[] = [
  { id: 'maya_pro', name: 'Maya', plan: 'Pro', isInternal: true },
  { id: 'liam_free', name: 'Liam', plan: 'Free', isInternal: false },
];

const QUICK_ROLLOUTS = [10, 25, 50, 100] as const;

const SAMPLE_USERS = Array.from({ length: 100 }, (_, i) => ({
  id: `user_${String(i + 1).padStart(3, '0')}`,
  plan: i % 3 === 0 ? ('Pro' as const) : ('Free' as const),
  isInternal: i < 4,
}));

export type DemoAudience = AudienceRule;

/** Everything the demo flag can be set to. The hero's rollout track and this panel share it. */
export interface DemoState {
  on: boolean;
  audience: AudienceRule;
  pct: number;
  killed: boolean;
}

export const DEFAULT_DEMO_STATE: DemoState = { on: true, audience: 'everyone', pct: 10, killed: false };

export function HeroLiveApp({
  state: controlled,
  onStateChange,
}: { state?: DemoState; onStateChange?: (next: DemoState) => void } = {}) {
  const [local, setLocal] = useState<DemoState>(DEFAULT_DEMO_STATE);
  const demo = controlled ?? local;
  const update = (patch: Partial<DemoState>) => {
    const next = { ...demo, ...patch };
    setLocal(next);
    onStateChange?.(next);
  };
  const flagOn = demo.on;
  const setFlagOn = (on: boolean) => update({ on });
  const rolloutPct = demo.pct;
  const setRolloutPct = (pct: number) => update({ pct });
  const audience = demo.audience;
  const setAudience = (next: AudienceRule) => update({ audience: next });
  const killSwitch = demo.killed;
  const setKillSwitch = (killed: boolean) => update({ killed });
  const [viewerIndex, setViewerIndex] = useState(0);

  const viewer = VIEWERS[viewerIndex] ?? VIEWERS[0]!;

  const evalState = useMemo(() => {
    const rawBucket = computeBucket('new-checkout', 'prod-2026', viewer.id);
    const bucketPct = Math.floor(rawBucket / 1000);

    if (killSwitch) {
      return { showV2: false, bucketPct, reason: 'The kill switch overrides every other rule.' };
    }
    if (!flagOn) {
      return { showV2: false, bucketPct, reason: 'The flag is off, so nobody gets the new checkout.' };
    }
    if (audience === 'internal') {
      return {
        showV2: viewer.isInternal,
        bucketPct,
        reason: viewer.isInternal ? `${viewer.name} is on the QA team.` : `${viewer.name} isn’t on the QA team.`,
      };
    }
    if (audience === 'pro') {
      return {
        showV2: viewer.plan === 'Pro',
        bucketPct,
        reason: viewer.plan === 'Pro' ? `${viewer.name} is on the Pro plan.` : `${viewer.name} is on the free plan.`,
      };
    }
    const inPct = rawBucket < rolloutPct * 1000;
    return {
      showV2: inPct,
      bucketPct,
      reason: `${viewer.name} lands in bucket ${bucketPct}, which is ${inPct ? 'inside' : 'outside'} the first ${rolloutPct}%.`,
    };
  }, [audience, flagOn, killSwitch, rolloutPct, viewer]);

  // The same rule, applied to 100 sample users, so the rollout is visible as people.
  const reached = useMemo(
    () =>
      SAMPLE_USERS.map((u) => {
        if (killSwitch || !flagOn) return false;
        if (audience === 'internal') return u.isInternal;
        if (audience === 'pro') return u.plan === 'Pro';
        return computeBucket('new-checkout', 'prod-2026', u.id) < rolloutPct * 1000;
      }),
    [audience, flagOn, killSwitch, rolloutPct],
  );
  const reachedCount = reached.filter(Boolean).length;

  return (
    <div className="site-sheet overflow-hidden">
      <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)]">
        {/* Left: Flag Control Sheet */}
        <div
          className="flex min-w-0 flex-col justify-between border-b p-5 sm:p-6 lg:border-r lg:border-b-0"
          style={{ borderColor: 'var(--x-line)' }}
        >
          <div className="space-y-6">
            {/* Flag header */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="font-mono text-md font-medium" style={{ color: 'var(--x-fg)' }}>
                  new-checkout
                </span>
                <span
                  className="inline-flex items-center gap-1 rounded-[var(--x-radius-sm)] px-1.5 py-0.5 text-2xs font-medium"
                  style={{
                    backgroundColor: killSwitch
                      ? 'var(--x-bad-soft)'
                      : flagOn
                        ? 'var(--x-ok-soft)'
                        : 'var(--x-surface)',
                    color: killSwitch ? 'var(--x-bad)' : flagOn ? 'var(--x-ok)' : 'var(--x-fg-2)',
                  }}
                >
                  <StatusDot tone={killSwitch ? 'bad' : flagOn ? 'ok' : 'neutral'} />
                  {killSwitch ? 'Killed' : flagOn ? 'Live' : 'Off'}
                </span>
              </div>
              <Switch size="lg" checked={flagOn} onCheckedChange={setFlagOn} label="Turn the new-checkout flag on or off" />
            </div>

            {/* Target audience */}
            <div className="grid grid-cols-3 gap-1.5 rounded-[var(--x-radius)] p-1" style={{ backgroundColor: 'var(--x-surface)' }}>
              {(
                [
                  { id: 'everyone', label: 'Everyone' },
                  { id: 'pro', label: 'Pro users' },
                  { id: 'internal', label: 'Just QA' },
                ] as const
              ).map((item) => {
                const active = audience === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAudience(item.id)}
                    className="relative rounded-[var(--x-radius-sm)] py-1.5 text-xs font-medium transition-colors"
                  >
                    {active ? (
                      <motion.span
                        layoutId="site-audience-pill"
                        transition={{ type: 'spring', bounce: 0.15, duration: 0.25 }}
                        className="absolute inset-0 rounded-[var(--x-radius-sm)]"
                        style={{ backgroundColor: 'var(--x-raised)', border: '1px solid var(--x-line-strong)' }}
                      />
                    ) : null}
                    <span
                      className="relative z-10"
                      style={{ color: active ? 'var(--x-fg)' : 'var(--x-fg-2)' }}
                    >
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Rollout percentage slider */}
            <div className={audience !== 'everyone' || !flagOn || killSwitch ? 'opacity-45' : ''}>
              <div className="mb-2 flex items-baseline justify-between">
                <span className="text-sm font-medium" style={{ color: 'var(--x-fg-2)' }}>
                  Rollout
                </span>
                <span className="font-mono text-lg font-medium tabular" style={{ color: 'var(--x-fg)' }}>
                  {rolloutPct}%
                </span>
              </div>

              <Slider.Root
                className="relative flex h-6 w-full touch-none select-none items-center"
                value={[rolloutPct]}
                max={100}
                step={1}
                disabled={audience !== 'everyone' || !flagOn || killSwitch}
                aria-label="new-checkout traffic percentage"
                onValueChange={([v]) => {
                  if (typeof v === 'number') setRolloutPct(v);
                }}
              >
                <Slider.Track
                  className="relative h-1.5 grow overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--x-surface)' }}
                >
                  <Slider.Range className="absolute h-full rounded-full" style={{ backgroundColor: 'var(--x-accent)' }} />
                </Slider.Track>
                <Slider.Thumb
                  aria-label="Rollout percentage"
                  className="block h-5 w-5 cursor-grab rounded-full border-2 border-accent bg-raised shadow-[0_1px_3px_rgb(0_0_0/0.2)] active:cursor-grabbing"
                />
              </Slider.Root>

              <div className="mt-2.5 flex items-center gap-1.5">
                {QUICK_ROLLOUTS.map((pct) => {
                  const selected = rolloutPct === pct;
                  return (
                    <button
                      key={pct}
                      type="button"
                      disabled={audience !== 'everyone' || !flagOn || killSwitch}
                      onClick={() => setRolloutPct(pct)}
                      className="min-w-0 flex-1 rounded-[var(--x-radius-sm)] border py-1 font-mono text-xs tabular transition-colors disabled:opacity-50"
                      style={{
                        borderColor: selected ? 'var(--x-accent)' : 'var(--x-line)',
                        backgroundColor: selected ? 'var(--x-accent)' : 'var(--x-raised)',
                        color: selected ? 'var(--x-accent-fg)' : 'var(--x-fg-2)',
                      }}
                    >
                      {pct}%
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 100 sample users */}
          <div className="mt-6">
            <div className="mb-2.5 flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium text-fg-2">Who gets it</span>
              <span className="text-fg-2 tabular">
                <span className="font-medium text-fg">{reachedCount}</span> of 100 sample users
              </span>
            </div>
            <div className="grid grid-cols-[repeat(20,minmax(0,1fr))] gap-1" aria-hidden="true">
              {reached.map((on, i) => (
                <span
                  key={SAMPLE_USERS[i]!.id}
                  className="aspect-square rounded-full transition-[background-color,transform] duration-[var(--x-base)]"
                  style={{
                    backgroundColor: on ? 'var(--x-accent)' : 'var(--x-sunken)',
                    transform: on ? 'scale(1)' : 'scale(0.72)',
                  }}
                />
              ))}
            </div>
            <p className="mt-2 text-xs text-fg-2">
              Each dot is a user. Raise the rollout and new people join; nobody already in drops out.
            </p>
          </div>

          {/* Emergency Kill Switch */}
          <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--x-line)' }}>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium" style={{ color: 'var(--x-fg)' }}>
                  Kill switch
                </span>
                {killSwitch ? (
                  <span className="rounded-[var(--x-radius-sm)] bg-bad-soft px-1.5 py-0.5 text-2xs font-medium text-bad">
                    Everyone gets the old checkout
                  </span>
                ) : null}
              </div>
              <Switch checked={killSwitch} onCheckedChange={setKillSwitch} label="Kill switch" />
            </div>
          </div>
        </div>

        {/* Right: Simulated Live Customer App */}
        <div className="flex min-w-0 flex-col justify-between p-5 sm:p-6" style={{ backgroundColor: 'var(--x-surface)' }}>
          {/* Viewer switcher bar */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium" style={{ color: 'var(--x-fg)' }}>
              Viewing as {viewer.name}, {viewer.plan === 'Pro' ? 'on the Pro plan' : 'on the free plan'}
            </span>

            <button
              type="button"
              onClick={() => setViewerIndex((i) => (i + 1) % VIEWERS.length)}
              className="site-btn site-btn-secondary site-btn-sm"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Switch user</span>
            </button>
          </div>

          {/* App screen surface */}
          <div
            className="flex flex-1 flex-col overflow-hidden rounded-[var(--x-radius-lg)] border"
            style={{
              backgroundColor: 'var(--x-raised)',
              borderColor: 'var(--x-line-strong)',
            }}
          >
            {/* Browser chrome, so this reads as someone else's app */}
            <div className="flex items-center gap-3 border-b px-3 py-2" style={{ borderColor: 'var(--x-line)' }} aria-hidden="true">
              <span className="flex gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
                <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
                <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
              </span>
              <span className="min-w-0 flex-1 truncate rounded-[var(--x-radius-sm)] bg-surface px-2.5 py-1 text-center text-2xs text-fg-2">
                acme.cloud/checkout
              </span>
              <span className="w-[42px]" />
            </div>
            {/* Status ribbon inside app preview */}
            {killSwitch ? (
              <div className="flex items-center justify-between gap-2 border-b bg-bad-soft px-4 py-2 text-xs font-medium text-bad" style={{ borderColor: 'var(--x-line)' }}>
                <span className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Kill switch is on, so everyone gets the old checkout
                </span>
              </div>
            ) : (
              <div
                className="flex items-center justify-between gap-2 border-b px-4 py-2 text-xs"
                style={{
                  borderColor: 'var(--x-line)',
                  backgroundColor: evalState.showV2 ? 'var(--x-selected)' : 'var(--x-surface)',
                  color: evalState.showV2 ? 'var(--x-fg)' : 'var(--x-fg-2)',
                }}
              >
                <span className="flex items-center gap-2 font-medium">
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: evalState.showV2 ? 'var(--x-accent)' : 'var(--x-fg-3)' }}
                    aria-hidden="true"
                  />
                  {evalState.showV2 ? `${viewer.name} gets the new checkout` : `${viewer.name} gets the old checkout`}
                </span>
              </div>
            )}

            {/* Dynamic Checkout Body */}
            <div className="flex flex-1 flex-col justify-center p-5 sm:p-6">
              <div className="mb-5 flex items-baseline justify-between border-b pb-4" style={{ borderColor: 'var(--x-line)' }}>
                <div className="text-md font-medium" style={{ color: 'var(--x-fg)' }}>
                  Acme Cloud, Pro plan
                </div>
                <div className="font-mono text-lg font-medium tabular" style={{ color: 'var(--x-fg)' }}>
                  $49.00
                </div>
              </div>

              <AnimatePresence mode="wait">
                {evalState.showV2 ? (
                  <motion.div
                    key="v2"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.14 }}
                    className="space-y-4"
                  >
                    <button type="button" className="site-btn site-btn-lg w-full border-fg bg-fg text-bg">
                      <Zap className="h-4 w-4" aria-hidden="true" />
                      <span>Pay $49 in one click</span>
                    </button>

                    <div className="flex flex-wrap gap-2">
                      <input
                        type="text"
                        readOnly
                        value="SAVE20, $9.80 off"
                        aria-label="Applied promo code"
                        className="h-10 min-w-0 flex-1 basis-56 rounded-[var(--x-radius)] border px-3 font-mono text-sm"
                        style={{
                          borderColor: 'var(--x-line)',
                          backgroundColor: 'var(--x-bg)',
                          color: 'var(--x-ok)',
                        }}
                      />
                      <span
                        className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--x-radius)] border px-3 text-sm font-medium text-ok"
                        style={{ borderColor: 'var(--x-line)', backgroundColor: 'var(--x-ok-soft)' }}
                      >
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        Applied
                      </span>
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="v1"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.14 }}
                    className="space-y-3"
                  >
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <div
                        className="flex h-10 items-center gap-2 rounded-[var(--x-radius)] border px-3 font-mono text-xs"
                        style={{ borderColor: 'var(--x-line)', backgroundColor: 'var(--x-bg)', color: 'var(--x-fg-2)' }}
                      >
                        <CreditCard className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>4242 •••• •••• 4242</span>
                      </div>
                      <div
                        className="flex h-10 items-center rounded-[var(--x-radius)] border px-3 font-mono text-xs"
                        style={{ borderColor: 'var(--x-line)', backgroundColor: 'var(--x-bg)', color: 'var(--x-fg-2)' }}
                      >
                        12/29, CVC 424
                      </div>
                    </div>
                    <button type="button" className="site-btn site-btn-secondary site-btn-lg w-full">
                      <Lock className="h-4 w-4" aria-hidden="true" />
                      <span>Pay $49</span>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
          <p className="mt-3 text-sm text-fg-2" aria-live="polite">
            <span className="font-medium text-fg">Why: </span>
            {evalState.reason}
          </p>
        </div>
      </div>
    </div>
  );
}
