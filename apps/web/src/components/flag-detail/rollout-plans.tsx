'use client';

import { useEffect, useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Badge, Button, Dialog, Input, Select } from '@x1991/ui';
import type { FlagValueType, ServeSpec, Variation } from '@x1991/toggle-engine';
import { apiFetch } from '@/lib/client-api';
import { ROLLOUT_SCALE, formatStepPercent } from '@/lib/flag-describe';

export interface RolloutPlanStep {
  percentage: number;
  at: number;
  status: 'pending' | 'applied' | 'skipped' | 'failed';
  appliedAt: number | null;
  error?: string | null;
}

export interface RolloutPlan {
  id: string;
  flagKey: string;
  environment: { key: string; name: string };
  variation: string;
  otherVariation: string;
  status: 'running' | 'paused' | 'completed' | 'cancelled';
  pausedReason: string | null;
  steps: RolloutPlanStep[];
  currentPercentage: number | null;
  nextStepAt: number | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export const MAX_STEPS = 10;
const MIN_GAP_MS = 15 * 60_000;

export function isActivePlan(plan: RolloutPlan): boolean {
  return plan.status === 'running' || plan.status === 'paused';
}

const stepWhen = (ms: number) =>
  new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));

const longWhen = (ms: number) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));

const dayWhen = (ms: number) =>
  new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ms));

/** "Fri 09:00" within the coming week, "Fri 18 Dec, 09:00" further out. */
function when(ms: number): string {
  return Math.abs(ms - Date.now()) < 6 * 24 * 60 * 60 * 1000 ? stepWhen(ms) : longWhen(ms);
}

function shortName(email: string): string {
  return email ? email.split('@')[0]! : 'a teammate';
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DDTHH:mm` in local time, the format datetime-local inputs use. */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function daysAheadAtNine(days: number): number {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}

function timeZoneLabel(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset =
    new Intl.DateTimeFormat(undefined, { timeZoneName: 'shortOffset' })
      .formatToParts(new Date())
      .find((p) => p.type === 'timeZoneName')?.value ?? '';
  return offset ? `${zone.replace(/_/g, ' ')} (${offset})` : zone.replace(/_/g, ' ');
}

// ---- the track ---------------------------------------------------------------

/**
 * The plan as a track in the landing hero's language: ink fills up to the step
 * that is live, the live step is the red knob, steps still to come are dots.
 */
export function RolloutPlanTrack({ plan }: { plan: RolloutPlan }) {
  const stops = [{ label: 'Start', step: null as RolloutPlanStep | null }, ...plan.steps.map((s) => ({ label: formatStepPercent(s.percentage), step: s }))];
  const last = stops.length - 1;
  let current = 0;
  plan.steps.forEach((s, i) => {
    if (s.status === 'applied') current = i + 1;
  });
  const next = plan.steps.findIndex((s) => s.status === 'pending') + 1; // 0 when none
  const f = last === 0 ? 0 : current / last;
  const live = current > 0;
  const running = plan.status === 'running';
  const key = new Set([0, current, next, last]);
  const pos = (i: number) => `calc(var(--pad) + var(--knob) / 2 + ${last === 0 ? 0 : i / last} * (100% - 2 * var(--pad) - var(--knob)))`;

  return (
    <div className="[--knob:18px] [--pad:3px]">
      <div
        role="img"
        aria-label={`${plan.steps.map((s) => `${formatStepPercent(s.percentage)} ${s.status === 'applied' ? 'done' : s.status === 'pending' ? `on ${longWhen(s.at)}` : s.status}`).join(', ')}`}
        className={`relative h-7 rounded-full border-2 bg-sunken ${live ? 'border-fg' : 'border-line-strong'}`}
      >
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 rounded-full bg-fg transition-[width] duration-[var(--x-base)]"
          style={{ width: live ? `calc(var(--knob) + 2 * var(--pad) + ${f} * (100% - 2 * var(--pad) - var(--knob)))` : '0px' }}
        />
        {stops.map((s, i) =>
          i === current ? null : (
            <span
              key={i}
              aria-hidden="true"
              className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full ${
                i < current ? 'h-1.5 w-1.5 bg-bg/60' : s.step?.status === 'skipped' || s.step?.status === 'failed' ? 'h-1.5 w-1.5 bg-fg-3/25' : 'h-1.5 w-1.5 bg-fg-3/50'
              }`}
              style={{ left: pos(i) }}
            />
          ),
        )}
        <span
          aria-hidden="true"
          className={`absolute top-1/2 h-[var(--knob)] w-[var(--knob)] -translate-x-1/2 -translate-y-1/2 rounded-full shadow-[0_1px_4px_rgb(0_0_0/0.25)] transition-[left] duration-[var(--x-base)] ${
            live && running ? 'bg-accent' : 'bg-fg-2'
          }`}
          style={{ left: pos(current) }}
        />
      </div>
      <div className="relative mt-1.5 h-4 text-2xs" aria-hidden="true">
        {stops.map((s, i) => (
          <span
            key={i}
            className={`absolute top-0 whitespace-nowrap tabular ${
              i === 0 ? '' : i === last ? '-translate-x-full' : '-translate-x-1/2'
            } ${i === current ? 'font-medium text-fg' : 'text-fg-3'} ${stops.length > 6 && !key.has(i) ? 'hidden sm:block' : ''}`}
            style={{ left: i === 0 ? '0px' : i === last ? '100%' : pos(i) }}
          >
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

// ---- the active plan card ------------------------------------------------------

export function RolloutPlanCard({
  plan,
  canManage,
  lockReason,
  busy,
  onPause,
  onResume,
  onCancel,
}: {
  plan: RolloutPlan;
  canManage: boolean;
  lockReason: string | null;
  busy: boolean;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
}) {
  const paused = plan.status === 'paused';
  const nextStep = plan.steps.find((s) => s.status === 'pending');
  const env = plan.environment.name;
  const lastAt = plan.steps[plan.steps.length - 1]?.at;
  const now =
    plan.currentPercentage === null
      ? `Nobody in ${env} has been moved yet.`
      : `${formatStepPercent(plan.currentPercentage)} of everyone else in ${env} get ${plan.variation}.`;
  const next = nextStep
    ? paused
      ? `Next when resumed: ${formatStepPercent(nextStep.percentage)}, planned for ${when(nextStep.at)}.`
      : `Next: ${formatStepPercent(nextStep.percentage)} on ${when(plan.nextStepAt ?? nextStep.at)}.`
    : null;

  return (
    <section aria-label="Gradual rollout" className="rounded-[var(--x-radius-lg)] border border-line bg-raised p-5 shadow-[var(--x-shadow-sheet)]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-medium text-fg">Gradual rollout</h2>
          {paused ? <Badge tone="warn">Paused</Badge> : <Badge outline>Running</Badge>}
        </div>
        {canManage ? (
          <div className="flex items-center gap-1.5">
            {paused ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={onResume}>
                Resume
              </Button>
            ) : (
              <Button size="sm" variant="secondary" disabled={busy} onClick={onPause}>
                Pause
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
              Cancel rollout
            </Button>
          </div>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-fg" aria-live="polite">
        {now} {next ? <span className="text-fg-2">{next}</span> : null}
      </p>

      {paused && plan.pausedReason ? (
        <p role="note" className="mt-3 rounded-[var(--x-radius)] border border-line bg-surface px-3 py-2 text-xs text-fg-2">
          {plan.pausedReason}
        </p>
      ) : null}

      <div className="mt-4">
        <RolloutPlanTrack plan={plan} />
      </div>

      <p className="mt-2 text-xs text-fg-3">
        Planned by {shortName(plan.createdBy)}
        {lastAt ? ` · last step ${dayWhen(lastAt)}` : ''}
        {!canManage && lockReason ? ` · ${lockReason}` : ''}
      </p>
    </section>
  );
}

// ---- finished plans ------------------------------------------------------------

function pastLine(plan: RolloutPlan): string {
  const ramp = plan.steps.map((s) => formatStepPercent(s.percentage)).join(' → ');
  const end = plan.finishedAt ?? plan.updatedAt;
  const reached = plan.currentPercentage === null ? 'before any step' : `at ${formatStepPercent(plan.currentPercentage)}`;
  const outcome = plan.status === 'completed' ? `finished on ${dayWhen(end)}` : `cancelled ${reached} on ${dayWhen(end)}`;
  return `${ramp} · ${outcome} · by ${shortName(plan.createdBy)}`;
}

export function PastRollouts({ plans }: { plans: RolloutPlan[] }) {
  if (plans.length === 0) return null;
  return (
    <details className="group mt-4 border-t border-line pt-3 text-xs">
      <summary className="cursor-pointer text-fg-2 select-none hover:text-fg">
        Past rollouts <span className="text-fg-3">({plans.length})</span>
      </summary>
      <ul className="mt-2 space-y-1.5">
        {plans.map((p) => (
          <li key={p.id} className="text-fg-2 [overflow-wrap:anywhere]">
            {pastLine(p)}
          </li>
        ))}
      </ul>
    </details>
  );
}

// ---- planning dialog -----------------------------------------------------------

interface DraftStep {
  pct: string;
  /** datetime-local value, or "now" for the first step. */
  at: string;
}

const PRESETS: Array<{ id: string; label: string; build: () => DraftStep[] }> = [
  {
    id: 'week',
    label: '1% → 10% → 50% → 100% over a week',
    build: () => [
      { pct: '1', at: 'now' },
      { pct: '10', at: toLocalInput(daysAheadAtNine(1)) },
      { pct: '50', at: toLocalInput(daysAheadAtNine(3)) },
      { pct: '100', at: toLocalInput(daysAheadAtNine(7)) },
    ],
  },
  {
    id: 'days',
    label: '10% → 50% → 100% over 3 days',
    build: () => [
      { pct: '10', at: 'now' },
      { pct: '50', at: toLocalInput(daysAheadAtNine(1)) },
      { pct: '100', at: toLocalInput(daysAheadAtNine(3)) },
    ],
  },
];

/** The same rules the server applies, so problems show while editing. */
function stepProblems(steps: DraftStep[], now: number): Array<string | null> {
  let prevPct = -Infinity;
  let prevAt = -Infinity;
  return steps.map((s, i) => {
    const pct = Number(s.pct);
    if (s.pct.trim() === '' || !Number.isFinite(pct) || pct < 0 || pct > 100) return 'Enter a percentage from 0 to 100.';
    if (Math.abs(Math.round(pct * 1000) - pct * 1000) > 1e-6) return 'Use at most three decimal places.';
    if (pct < prevPct) return `Can’t go down from ${formatStepPercent(prevPct)}. Steps only stay the same or go up.`;
    prevPct = pct;
    const at = s.at === 'now' ? now : new Date(s.at).getTime();
    if (!Number.isFinite(at)) return 'Pick a date and time.';
    if (s.at !== 'now' && at <= now) return 'That time has already passed.';
    if (i > 0 && at <= prevAt) return `Pick a time after step ${i}.`;
    if (i > 0 && at - prevAt < MIN_GAP_MS) return `Leave at least 15 minutes after step ${i}.`;
    prevAt = at;
    return null;
  });
}

/** Share of `serve` that goes to `variation`, in percent. */
function currentShare(serve: ServeSpec, variation: string): number {
  if (serve.kind === 'variation') return serve.variation === variation ? 100 : 0;
  const w = serve.weights.find((x) => x.variation === variation)?.weight ?? 0;
  return (w / ROLLOUT_SCALE) * 100;
}

export function RolloutPlanDialog({
  open,
  onClose,
  orgSlug,
  project,
  flagKey,
  valueType,
  variations,
  envKey,
  envName,
  isProtected,
  enabled,
  offVariation,
  currentServe,
  onPlanned,
}: {
  open: boolean;
  onClose: () => void;
  orgSlug: string;
  project: string;
  flagKey: string;
  valueType: FlagValueType;
  variations: Variation[];
  envKey: string;
  envName: string;
  isProtected: boolean;
  enabled: boolean;
  offVariation: string;
  currentServe: ServeSpec;
  onPlanned: (plan: RolloutPlan) => void;
}) {
  const isBoolean = valueType === 'boolean' && variations.length === 2;
  const defaultVariation = isBoolean ? (variations.find((v) => v.value === true)?.key ?? variations[0]?.key ?? '') : '';
  const [variation, setVariation] = useState(defaultVariation);
  const [other, setOther] = useState('');
  const [steps, setSteps] = useState<DraftStep[]>([]);
  const [preset, setPreset] = useState<string | null>('week');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const zone = useMemo(() => (open ? timeZoneLabel() : ''), [open]);

  useEffect(() => {
    if (!open) return;
    setSteps(PRESETS[0]!.build());
    setPreset('week');
    setConfirmed(false);
    setError(null);
    setNow(Date.now());
    const v = isBoolean ? defaultVariation : (variations.find((x) => x.key !== offVariation)?.key ?? variations[0]?.key ?? '');
    setVariation(v);
    setOther(
      isBoolean
        ? (variations.find((x) => x.key !== v)?.key ?? '')
        : offVariation !== v
          ? offVariation
          : (variations.find((x) => x.key !== v)?.key ?? ''),
    );
    // Only reset when the dialog opens, not while the person edits.
  }, [open]);

  // Keep "now" fresh so a dialog left open doesn't accept times that have since passed.
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [open]);

  const problems = stepProblems(steps, now);
  const valid = steps.length > 0 && problems.every((p) => p === null) && variation && other && variation !== other;
  const needsConfirm = isProtected;
  const startsNow = steps[0]?.at === 'now';

  const update = (i: number, patch: Partial<DraftStep>) => {
    setPreset(null);
    setSteps((prev) => prev.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  };
  const addStep = () => {
    setPreset(null);
    setSteps((prev) => {
      const last = prev[prev.length - 1];
      const lastAt = !last ? Date.now() : last.at === 'now' ? Date.now() : new Date(last.at).getTime();
      const base = Number.isFinite(lastAt) ? lastAt : Date.now();
      const nextPct = Math.min(100, Math.max(Number(last?.pct) || 0, 0) * 2 || 10);
      return [...prev, { pct: String(nextPct), at: toLocalInput(base + 24 * 60 * 60 * 1000) }];
    });
  };
  const removeStep = (i: number) => {
    setPreset(null);
    setSteps((prev) => {
      const next = prev.filter((_, j) => j !== i);
      // "Now" only makes sense for the first step.
      return next.map((s, j) => (j > 0 && s.at === 'now' ? { ...s, at: toLocalInput(Date.now() + 60 * 60 * 1000) } : s));
    });
  };

  const share = variation ? currentShare(currentServe, variation) : 0;
  const firstPct = Number(steps[0]?.pct);
  const lowers = Number.isFinite(firstPct) && firstPct < share;

  const parts = steps.map((s) => {
    const p = formatStepPercent(Number(s.pct));
    return s.at === 'now' ? `${p} now` : `${p} on ${longWhen(new Date(s.at).getTime())}`;
  });
  const ramp = parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')}, then ${parts[parts.length - 1]}`;
  const sentence = valid ? `Everyone else in ${envName} gets ${variation}: ${ramp}. The rest get ${other}.` : null;

  const submit = async () => {
    if (!valid) return setError('Fix the steps marked above first.');
    if (needsConfirm && !confirmed) return setError(`Tick the box to confirm this changes ${envName}.`);
    setSubmitting(true);
    setError(null);
    try {
      const plan = await apiFetch<RolloutPlan>(`/api/orgs/${orgSlug}/projects/${project}/flags/${flagKey}/rollout-plans`, {
        method: 'POST',
        body: JSON.stringify({
          environment: envKey,
          variation,
          otherVariation: other,
          steps: steps.map((s) => ({ percentage: Number(s.pct), at: s.at === 'now' ? 'now' : new Date(s.at).getTime() })),
        }),
      });
      onPlanned(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t plan this rollout. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={560}
      title={`Plan a gradual rollout in ${envName}`}
      description="Toggle moves everyone else through these steps on schedule. You can pause or cancel at any point."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={submitting || !valid || (needsConfirm && !confirmed)} onClick={() => void submit()}>
            {submitting ? 'Saving…' : startsNow ? 'Start rollout' : 'Schedule rollout'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {!isBoolean ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-fg">
              Roll out
              <Select className="mt-1" value={variation} onChange={(e) => setVariation(e.target.value)}>
                {variations.map((v) => (
                  <option key={v.key} value={v.key}>
                    {v.key}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block text-xs font-medium text-fg">
              The rest get
              <Select className="mt-1" value={other} onChange={(e) => setOther(e.target.value)}>
                {variations
                  .filter((v) => v.key !== variation)
                  .map((v) => (
                    <option key={v.key} value={v.key}>
                      {v.key}
                    </option>
                  ))}
              </Select>
            </label>
          </div>
        ) : null}

        <div>
          <span className="text-xs font-medium text-fg">Start from</span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={preset === p.id}
                onClick={() => {
                  setSteps(p.build());
                  setPreset(p.id);
                  setNow(Date.now());
                }}
                className={`rounded-full border px-2.5 py-1 text-xs tabular transition-colors ${
                  preset === p.id ? 'border-fg bg-fg text-bg' : 'border-line-strong bg-raised text-fg hover:bg-surface'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <fieldset>
          <legend className="text-xs font-medium text-fg">Steps</legend>
          <ol className="mt-1.5 space-y-2">
            {steps.map((s, i) => (
              <li key={i}>
                <div className="grid grid-cols-[1.25rem_5.5rem_minmax(0,1fr)_1.75rem] items-center gap-2">
                  <span className="text-right text-xs text-fg-3 tabular">{i + 1}</span>
                  <div className="relative">
                    <Input
                      aria-label={`Step ${i + 1}: percent who get ${variation}`}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100}
                      step="any"
                      className="pr-6 tabular"
                      value={s.pct}
                      aria-invalid={Boolean(problems[i]) && /percent|decimal|go down/i.test(problems[i] ?? '')}
                      onChange={(e) => update(i, { pct: e.target.value })}
                    />
                    <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-fg-3">%</span>
                  </div>
                  {s.at === 'now' ? (
                    <div className="flex h-8 items-center justify-between gap-2 rounded-[var(--x-radius)] border border-dashed border-line px-2.5 text-sm text-fg">
                      <span>Now</span>
                      <button
                        type="button"
                        className="text-xs text-fg-2 underline underline-offset-2 hover:text-fg"
                        onClick={() => update(i, { at: toLocalInput(Date.now() + 60 * 60 * 1000) })}
                      >
                        Pick a time
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <Input
                        aria-label={`Step ${i + 1}: when`}
                        type="datetime-local"
                        className="min-w-0 flex-1"
                        value={s.at}
                        min={toLocalInput(now)}
                        onChange={(e) => update(i, { at: e.target.value })}
                      />
                      {i === 0 ? (
                        <button
                          type="button"
                          className="shrink-0 text-xs text-fg-2 underline underline-offset-2 hover:text-fg"
                          onClick={() => update(0, { at: 'now' })}
                        >
                          Now
                        </button>
                      ) : null}
                    </div>
                  )}
                  {steps.length > 1 ? (
                    <button
                      type="button"
                      aria-label={`Remove step ${i + 1}`}
                      onClick={() => removeStep(i)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--x-radius-sm)] text-fg-3 hover:bg-hover hover:text-fg"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
                {problems[i] ? <p className="mt-1 pl-7 text-xs text-bad">{problems[i]}</p> : null}
              </li>
            ))}
          </ol>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 pl-7">
            {steps.length < MAX_STEPS ? (
              <Button size="sm" variant="ghost" onClick={addStep}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add step
              </Button>
            ) : (
              <span className="text-xs text-fg-3">That’s the most steps a plan can have.</span>
            )}
            <span className="text-xs text-fg-3">Times are in {zone}</span>
          </div>
        </fieldset>

        {sentence ? (
          <div className="space-y-1 rounded-[var(--x-radius)] bg-surface px-3 py-2.5 text-sm">
            <p className="text-fg">{sentence}</p>
            <p className="text-xs text-fg-2">
              People who get {variation} keep it as the percentage grows. Each step goes live within 15 minutes of its time.
            </p>
            {!enabled ? (
              <p className="text-xs text-fg-2">
                Targeting is off in {envName}, so everyone gets the off variation until you turn it on.
              </p>
            ) : null}
            {lowers ? (
              <p className="text-xs text-fg-2">
                Everyone else gets {variation} for {formatStepPercent(Number(share.toFixed(3)))} now, so the first step lowers that to{' '}
                {formatStepPercent(firstPct)}.
              </p>
            ) : null}
          </div>
        ) : null}

        {needsConfirm ? (
          <label className="flex items-start gap-2 rounded-[var(--x-radius)] border border-line-strong px-3 py-2.5 text-sm text-fg">
            <input
              type="checkbox"
              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--x-fg)]"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>I understand this changes what {envName} users get, on this schedule, without asking again.</span>
          </label>
        ) : null}

        {error ? <p className="text-xs text-bad">{error}</p> : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}
