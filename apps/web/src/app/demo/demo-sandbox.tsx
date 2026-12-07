'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import * as Slider from '@radix-ui/react-slider';
import { computeBucket, evaluateAll, type EvaluationContext, type RulesetV1 } from '@x1991/toggle-engine';
import { Badge, Button, Card, Field, Input, Select, StatusDot, Switch } from '@x1991/ui';

const PRESET_CONTEXTS: Array<{ label: string; context: EvaluationContext }> = [
  {
    label: 'Beta tester',
    context: { key: 'usr_ada_101', attributes: { email: 'ada@acme.dev', plan: 'free', appVersion: '2.0.0' } },
  },
  {
    label: 'Pro user (v2.4.0)',
    context: { key: 'usr_pro_24', attributes: { email: 'alex@startup.io', plan: 'pro', appVersion: '2.4.0' } },
  },
  {
    label: 'VIP target',
    context: { key: 'usr_vip_001', attributes: { email: 'vip@example.com', plan: 'free', appVersion: '1.9.0' } },
  },
  {
    label: 'Random visitor',
    context: { key: 'usr_anon_7842', attributes: { email: 'visitor@example.com', plan: 'free', appVersion: '2.1.0' } },
  },
];

export function DemoSandbox({ initialRuleset }: { initialRuleset: RulesetV1 }) {
  const [ruleset, setRuleset] = useState<RulesetV1>(initialRuleset);
  const [userKey, setUserKey] = useState('usr_anon_7842');
  const [email, setEmail] = useState('visitor@example.com');
  const [plan, setPlan] = useState('free');
  const [appVersion, setAppVersion] = useState('2.1.0');

  const context: EvaluationContext = useMemo(
    () => ({
      key: userKey || 'anonymous',
      attributes: { email, plan, appVersion },
    }),
    [userKey, email, plan, appVersion],
  );

  const evaluations = useMemo(() => evaluateAll(ruleset, context), [ruleset, context]);
  const checkoutFlag = ruleset.flags['one-click-checkout']!;
  const checkoutEval = evaluations['one-click-checkout'];
  const ctaEval = evaluations['checkout-cta-copy'];
  const rateEval = evaluations['rate-limit-tier'];
  const bucket = computeBucket(checkoutFlag.key, checkoutFlag.salt, context.key);

  const rolloutPct =
    checkoutFlag.defaultServe.kind === 'rollout'
      ? Math.round((checkoutFlag.defaultServe.weights[0]?.weight ?? 0) / 1000)
      : checkoutFlag.defaultServe.variation === 'on'
        ? 100
        : 0;

  const toggleFlag = (flagKey: string, enabled: boolean) => {
    setRuleset((prev) => ({
      ...prev,
      version: prev.version + 1,
      flags: {
        ...prev.flags,
        [flagKey]: { ...prev.flags[flagKey]!, enabled },
      },
    }));
  };

  const setRolloutPercent = (pct: number) => {
    const clamped = Math.max(0, Math.min(100, pct));
    const onWeight = clamped * 1000;
    const offWeight = 100_000 - onWeight;
    setRuleset((prev) => ({
      ...prev,
      version: prev.version + 1,
      flags: {
        ...prev.flags,
        'one-click-checkout': {
          ...prev.flags['one-click-checkout']!,
          defaultServe: {
            kind: 'rollout',
            bucketBy: 'key',
            weights: [
              { variation: 'on', weight: onWeight },
              { variation: 'off', weight: offWeight },
            ],
          },
        },
      },
    }));
  };

  return (
    <div className="site-wrap py-12">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-[-0.025em] text-fg">Sandbox</h1>
          <p className="mt-1.5 text-base text-fg-2">
            Flip the flags, change who’s visiting and see what they get. It all runs in your browser on the same engine
            the SDK uses, so what you see here is what your app would do.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <Button variant="secondary" size="sm" onClick={() => setRuleset(initialRuleset)}>
            Reset
          </Button>
          <Link href="/sign-up" className="site-btn site-btn-primary site-btn-sm">
            Start free
          </Link>
        </div>
      </div>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Left: Flag controls */}
        <div className="min-w-0 space-y-4">
          <Card className="p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-mono text-base font-medium text-fg">one-click-checkout</h2>
                <p className="text-xs text-fg-2">Segment rule, semver rule, and percentage rollout</p>
              </div>
              <Switch
                checked={checkoutFlag.enabled}
                onCheckedChange={(v) => toggleFlag('one-click-checkout', v)}
                label="Toggle one-click-checkout"
              />
            </div>

            <div className="mt-4 border-t border-line pt-4">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-medium text-fg">Fallthrough rollout</span>
                <span className="font-mono text-fg tabular">{rolloutPct}%</span>
              </div>
              <Slider.Root
                className="relative flex h-6 w-full touch-none select-none items-center"
                value={[rolloutPct]}
                max={100}
                step={1}
                aria-label="Fallthrough rollout percentage"
                onValueChange={([v]) => {
                  if (typeof v === 'number') setRolloutPercent(v);
                }}
              >
                <Slider.Track className="relative h-1.5 grow overflow-hidden rounded-full bg-sunken">
                  <Slider.Range className="absolute h-full rounded-full bg-accent" />
                </Slider.Track>
                <Slider.Thumb className="block h-4 w-4 cursor-grab rounded-full border-2 border-fg bg-raised focus-visible:outline-2 focus-visible:outline-fg" />
              </Slider.Root>
              <div className="mt-1 flex justify-between font-mono text-2xs text-fg-3">
                <span>0%</span>
                <span>Bucket {bucket.toLocaleString()} / 99,999</span>
                <span>100%</span>
              </div>
            </div>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-mono text-base font-medium text-fg">checkout-cta-copy</h2>
                <p className="text-xs text-fg-2">
                  Prerequisite: <code className="font-mono">one-click-checkout === on</code>
                </p>
              </div>
              <Switch
                checked={ruleset.flags['checkout-cta-copy']!.enabled}
                onCheckedChange={(v) => toggleFlag('checkout-cta-copy', v)}
                label="Toggle checkout-cta-copy"
              />
            </div>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-mono text-base font-medium text-fg">rate-limit-tier</h2>
                <p className="text-xs text-fg-2">Server-only limit (60 rpm free, 600 rpm pro/team)</p>
              </div>
              <Switch
                checked={ruleset.flags['rate-limit-tier']!.enabled}
                onCheckedChange={(v) => toggleFlag('rate-limit-tier', v)}
                label="Toggle rate-limit-tier"
              />
            </div>
          </Card>
        </div>

        {/* Right: Context & Live Trace */}
        <div className="min-w-0 space-y-4">
          <Card className="p-5">
            <h2 className="text-base font-medium text-fg">User being evaluated</h2>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {PRESET_CONTEXTS.map((p) => {
                const active = userKey === p.context.key;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setUserKey(p.context.key);
                      setEmail(String(p.context.attributes?.email ?? ''));
                      setPlan(String(p.context.attributes?.plan ?? 'free'));
                      setAppVersion(String(p.context.attributes?.appVersion ?? '2.0.0'));
                    }}
                    aria-pressed={active}
                    className={`rounded-[var(--x-radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'border-fg bg-selected text-fg'
                        : 'border-line bg-raised text-fg-2 hover:border-line-strong hover:text-fg'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="context.key" htmlFor="demo-key">
                <Input id="demo-key" value={userKey} onChange={(e) => setUserKey(e.target.value)} />
              </Field>
              <Field label="attributes.plan" htmlFor="demo-plan">
                <Select id="demo-plan" value={plan} onChange={(e) => setPlan(e.target.value)}>
                  <option value="free">free</option>
                  <option value="pro">pro</option>
                  <option value="team">team</option>
                </Select>
              </Field>
              <Field label="attributes.email" htmlFor="demo-email">
                <Input id="demo-email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="attributes.appVersion" htmlFor="demo-ver">
                <Input id="demo-ver" value={appVersion} onChange={(e) => setAppVersion(e.target.value)} />
              </Field>
            </div>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-medium text-fg">What this user sees</h2>
              <span className="inline-flex items-center gap-1.5 text-xs text-fg-2">
                <StatusDot tone={checkoutEval?.value ? 'ok' : 'neutral'} />
                {checkoutEval?.value ? 'One-click checkout' : 'Standard checkout'}
              </span>
            </div>
            <div className="mt-3 rounded-[var(--x-radius)] border border-line bg-surface p-4">
              <div className="flex items-center justify-between text-xs text-fg-2">
                <span>API rate limit</span>
                <span className="font-mono text-fg">{String(rateEval?.value ?? 60)} req/min</span>
              </div>
              <div
                aria-label="Preview of the checkout button"
                className={`mt-3 w-full ${checkoutEval?.value ? 'site-btn site-btn-primary' : 'site-btn site-btn-secondary'} site-btn-sm`}
              >
                {String(ctaEval?.value ?? 'Continue to payment')}
              </div>
            </div>

            <div className="mt-4 space-y-2 border-t border-line pt-4">
              {Object.values(evaluations).map((detail) => (
                <div
                  key={detail.key}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-[var(--x-radius-sm)] border border-line bg-surface px-3 py-2 font-mono text-xs"
                >
                  <span className="min-w-0 truncate text-fg">{detail.key}</span>
                  <span className="flex min-w-0 items-center gap-2">
                    <Badge tone={detail.reason === 'OFF' || detail.reason === 'PREREQUISITE_FAILED' ? 'bad' : 'neutral'}>
                      {detail.reason}
                    </Badge>
                    <span className="truncate text-fg-2">{JSON.stringify(detail.value)}</span>
                  </span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
