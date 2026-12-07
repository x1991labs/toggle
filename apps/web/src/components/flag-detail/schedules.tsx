'use client';

import { useEffect, useMemo, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Button, Dialog, Field, Input } from '@x1991/ui';
import type { TargetingRule, ServeSpec, Prerequisite } from '@x1991/toggle-engine';
import { apiFetch } from '@/lib/client-api';

export interface ScheduleItem {
  id: string;
  envKey: string;
  envName: string;
  kind: 'draft' | 'turn_on' | 'turn_off' | 'rollout';
  summary: string;
  runAt: number;
  status: 'pending' | 'running' | 'applied' | 'cancelled' | 'failed';
  createdByEmail: string;
  error: string | null;
}

export interface DraftPayload {
  enabled: boolean;
  offVariation: string;
  defaultServe: ServeSpec;
  targets: Record<string, string[]>;
  rules: TargetingRule[];
  prerequisites: Prerequisite[];
}

const whenFormat = (ms: number) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));

function lowerFirst(s: string): string {
  return s ? s[0]!.toLowerCase() + s.slice(1) : s;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DDTHH:mm` in local time, the format datetime-local inputs use. */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function tomorrowAtNine(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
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

/** "Scheduled: turn on in Production on Mon 9 Dec, 09:00 · Cancel" */
export function ScheduledList({
  schedules,
  canCancel,
  onCancel,
}: {
  schedules: ScheduleItem[];
  canCancel: (s: ScheduleItem) => boolean;
  onCancel: (s: ScheduleItem) => void;
}) {
  if (schedules.length === 0) return null;
  return (
    <section aria-label="Scheduled changes" className="rounded-[var(--x-radius-lg)] border border-line bg-raised px-4 py-2">
      <ul className="divide-y divide-line">
        {schedules.map((s) => {
          const what = `${lowerFirst(s.summary)} in ${s.envName}`;
          const when = whenFormat(s.runAt);
          const by = s.createdByEmail ? s.createdByEmail.split('@')[0] : null;
          return (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
              <CalendarClock className={`h-3.5 w-3.5 shrink-0 ${s.status === 'failed' ? 'text-bad' : 'text-fg-3'}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                {s.status === 'failed' ? (
                  <>
                    <span className="font-medium text-bad">Didn’t run:</span>{' '}
                    <span className="text-fg">
                      {what}, due {when}.
                    </span>{' '}
                    <span className="text-fg-2">{s.error}</span>
                  </>
                ) : s.status === 'running' ? (
                  <>
                    <span className="font-medium text-fg">Publishing now:</span> <span className="text-fg">{what}</span>
                  </>
                ) : (
                  <>
                    <span className="font-medium text-fg">Scheduled:</span>{' '}
                    <span className="text-fg">
                      {what} on {when}
                    </span>
                    {by ? <span className="text-fg-3"> · by {by}</span> : null}
                  </>
                )}
              </div>
              {s.status === 'pending' && canCancel(s) ? (
                <Button size="sm" variant="ghost" onClick={() => onCancel(s)} aria-label={`Cancel: ${what} on ${when}`}>
                  Cancel
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type Kind = ScheduleItem['kind'];

export function ScheduleDialog({
  open,
  onClose,
  orgSlug,
  project,
  flagKey,
  envKey,
  envName,
  enabled,
  draft,
  canRollout,
  rolloutTarget,
  onScheduled,
}: {
  open: boolean;
  onClose: () => void;
  orgSlug: string;
  project: string;
  flagKey: string;
  envKey: string;
  envName: string;
  enabled: boolean;
  /** Unsaved edits, if there are any. */
  draft: DraftPayload | null;
  canRollout: boolean;
  rolloutTarget: string;
  onScheduled: (item: ScheduleItem, usedDraft: boolean) => void;
}) {
  const [kind, setKind] = useState<Kind>('turn_on');
  const [pct, setPct] = useState('25');
  const [when, setWhen] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const zone = useMemo(() => (open ? timeZoneLabel() : ''), [open]);

  useEffect(() => {
    if (!open) return;
    setKind(draft ? 'draft' : enabled ? 'turn_off' : 'turn_on');
    setWhen(toLocalInput(tomorrowAtNine()));
    setError(null);
    // Only reset when the dialog opens, not while the person edits.
  }, [open]);

  const runAt = when ? new Date(when).getTime() : NaN;
  const pctNum = Number(pct);
  const pctValid = Number.isInteger(pctNum) && pctNum >= 0 && pctNum <= 100;
  const inPast = Number.isFinite(runAt) && runAt <= Date.now();

  const submit = async () => {
    if (!Number.isFinite(runAt)) return setError('Pick a date and time.');
    if (inPast) return setError('That time has already passed. Pick a time in the future.');
    if (kind === 'rollout' && !pctValid) return setError('Enter a whole percentage from 0 to 100.');
    if (kind === 'draft' && !draft) return setError('There are no unsaved edits to schedule.');
    setSubmitting(true);
    setError(null);
    try {
      const change =
        kind === 'draft'
          ? { kind, draft }
          : kind === 'rollout'
            ? { kind, percentage: pctNum }
            : { kind };
      const res = await apiFetch<{ schedule: ScheduleItem }>(
        `/api/orgs/${orgSlug}/projects/${project}/flags/${flagKey}/schedules`,
        { method: 'POST', body: JSON.stringify({ environment: envKey, runAt, change }) },
      );
      onScheduled(res.schedule, kind === 'draft');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t schedule this change. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const options: Array<{ value: Kind; label: string; hint?: string; disabled?: boolean }> = [
    {
      value: 'draft',
      label: 'Publish my unsaved edits',
      hint: draft ? 'Everything you changed on this page, as it is now.' : 'Edit the targeting first, then schedule it.',
      disabled: !draft,
    },
    { value: 'turn_on', label: 'Turn on' },
    { value: 'turn_off', label: 'Turn off' },
    ...(canRollout ? [{ value: 'rollout' as const, label: 'Set a percentage rollout for everyone else' }] : []),
  ];
  const sentence =
    kind === 'draft'
      ? 'Your edits publish'
      : kind === 'turn_on'
        ? 'Turns on'
        : kind === 'turn_off'
          ? 'Turns off'
          : `${pctValid ? pctNum : '…'}% of everyone else get ${rolloutTarget}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={480}
      title={`Schedule a change in ${envName}`}
      description="It goes live the first time your apps or this dashboard ask for flags after that time."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={submitting} onClick={() => void submit()}>
            {submitting ? 'Scheduling…' : 'Schedule change'}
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
        <fieldset>
          <legend className="text-xs font-medium text-fg">What should happen</legend>
          <div className="mt-2 space-y-1.5">
            {options.map((o) => (
              <label
                key={o.value}
                className={`flex items-start gap-2 text-sm ${o.disabled ? 'cursor-not-allowed text-fg-3' : 'text-fg'}`}
              >
                <input
                  type="radio"
                  name="schedule-kind"
                  className="mt-[3px] h-3.5 w-3.5 shrink-0 accent-[var(--x-fg)]"
                  value={o.value}
                  checked={kind === o.value}
                  disabled={o.disabled}
                  onChange={() => setKind(o.value)}
                />
                <span>
                  {o.label}
                  {o.hint ? <span className="block text-xs text-fg-3">{o.hint}</span> : null}
                </span>
              </label>
            ))}
          </div>
          {kind === 'rollout' ? (
            <div className="mt-2 flex items-center gap-2 pl-5">
              <div className="w-20">
                <Input
                  aria-label={`Percent who get ${rolloutTarget}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={100}
                  step={1}
                  value={pct}
                  aria-invalid={!pctValid}
                  onChange={(e) => setPct(e.target.value)}
                />
              </div>
              <span className="text-sm text-fg-2">% get {rolloutTarget}</span>
            </div>
          ) : null}
        </fieldset>

        <Field
          label="When"
          htmlFor="schedule-when"
          hint={`In your time zone: ${zone}`}
          error={inPast ? 'That time has already passed.' : undefined}
        >
          <Input
            id="schedule-when"
            type="datetime-local"
            value={when}
            min={toLocalInput(Date.now())}
            onChange={(e) => setWhen(e.target.value)}
          />
        </Field>
        {Number.isFinite(runAt) && !inPast ? (
          <p className="text-sm text-fg">
            {sentence} in {envName} on {whenFormat(runAt)}.
          </p>
        ) : null}
        {error ? <p className="text-xs text-bad">{error}</p> : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}
