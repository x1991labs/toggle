'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button, Dialog, Select, Skeleton } from '@x1991/ui';
import { apiFetch, apiGet } from '@/lib/client-api';
import type { ConfigChange } from '@/lib/flag-describe';

const PARTS: Array<{ field: ConfigChange['field']; label: string }> = [
  { field: 'enabled', label: 'On or off' },
  { field: 'offVariation', label: 'Off variation' },
  { field: 'targets', label: 'Individual targets' },
  { field: 'rules', label: 'Rules' },
  { field: 'defaultServe', label: 'Everyone else' },
  { field: 'prerequisites', label: 'Prerequisites' },
];

interface Preview {
  from: { key: string; name: string };
  to: { key: string; name: string; isProtected: boolean };
  changes: ConfigChange[];
  missingSegments: string[];
  blockedReason: string | null;
  /** The target environment needs a review, so copying is blocked for everyone. */
  reviewRequired?: boolean;
  needsConfirmation: boolean;
}

export interface EnvOption {
  key: string;
  name: string;
  isProtected: boolean;
}

function ChangeList({ label, lines }: { label: string; lines: string[] }) {
  return (
    <div className="min-w-0">
      <div className="text-2xs font-medium uppercase tracking-wide text-fg-3">{label}</div>
      {lines.length === 0 ? (
        <p className="mt-0.5 text-xs text-fg-3">Nothing</p>
      ) : (
        <ul className="mt-0.5 space-y-0.5">
          {lines.map((l, i) => (
            <li key={i} className="text-xs leading-relaxed text-fg [overflow-wrap:anywhere]">
              {l}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CopyDialog({
  open,
  onClose,
  orgSlug,
  project,
  flagKey,
  from,
  envs,
  hasUnsavedEdits,
  onCopied,
}: {
  open: boolean;
  onClose: () => void;
  orgSlug: string;
  project: string;
  flagKey: string;
  from: EnvOption;
  envs: EnvOption[];
  hasUnsavedEdits: boolean;
  onCopied: (toName: string) => void;
}) {
  const targets = envs.filter((e) => e.key !== from.key);
  const [to, setTo] = useState(targets[0]?.key ?? '');
  const [include, setInclude] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(PARTS.map((p) => [p.field, true])),
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTo((current) => (targets.some((t) => t.key === current) ? current : (targets[0]?.key ?? '')));
      setConfirmed(false);
      setSubmitError(null);
    }
  }, [open, from.key]);

  const chosen = PARTS.filter((p) => include[p.field]).map((p) => p.field);
  const includeParam = chosen.join(',');

  useEffect(() => {
    if (!open || !to || chosen.length === 0) return;
    let cancelled = false;
    setPreview(null);
    setLoadError(null);
    const url = `/api/orgs/${orgSlug}/projects/${project}/flags/${flagKey}/copy?from=${encodeURIComponent(from.key)}&to=${encodeURIComponent(to)}&include=${encodeURIComponent(includeParam)}`;
    apiGet<Preview>(url, 0)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Couldn’t load what would change');
      });
    return () => {
      cancelled = true;
    };
  }, [open, orgSlug, project, flagKey, from.key, to, includeParam]);

  const target = targets.find((t) => t.key === to);
  const toName = target?.name ?? to;
  const needsConfirm = Boolean(preview?.needsConfirmation || to === 'production');
  const canCopy =
    !!preview &&
    chosen.length > 0 &&
    preview.changes.length > 0 &&
    preview.missingSegments.length === 0 &&
    !preview.blockedReason &&
    (!needsConfirm || confirmed) &&
    !submitting;

  const submit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      await apiFetch(`/api/orgs/${orgSlug}/projects/${project}/flags/${flagKey}/copy`, {
        method: 'POST',
        body: JSON.stringify({
          from: from.key,
          to,
          include: Object.fromEntries(PARTS.map((p) => [p.field, Boolean(include[p.field])])),
          confirm: to,
        }),
      });
      onCopied(toName);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Copy failed. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const segmentsHref = `/app/projects/${project}/segments?env=${encodeURIComponent(to)}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={600}
      title={`Copy setup from ${from.name} to ${toName}`}
      description={`Copies what’s published in ${from.name} and publishes it in ${toName} right away.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!canCopy} onClick={() => void submit()}>
            {submitting ? 'Copying…' : `Copy to ${toName}`}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {hasUnsavedEdits ? (
          <p role="note" className="rounded-[var(--x-radius)] border border-line bg-surface px-3 py-2 text-xs text-fg-2">
            Your unsaved edits in {from.name} aren’t included. Save and publish them first if they should be copied.
          </p>
        ) : null}

        {targets.length > 1 ? (
          <label className="flex flex-wrap items-center gap-2 text-xs font-medium text-fg">
            Copy to
            <span className="w-48">
              <Select value={to} onChange={(e) => setTo(e.target.value)}>
                {targets.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </span>
          </label>
        ) : null}

        <fieldset>
          <legend className="text-xs font-medium text-fg">What to copy</legend>
          <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-3">
            {PARTS.map((p) => (
              <label key={p.field} className="flex items-center gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-[var(--x-fg)]"
                  checked={Boolean(include[p.field])}
                  onChange={(e) => setInclude((prev) => ({ ...prev, [p.field]: e.target.checked }))}
                />
                {p.label}
              </label>
            ))}
          </div>
        </fieldset>

        <section aria-live="polite" aria-busy={!preview && !loadError && chosen.length > 0}>
          <h3 className="text-xs font-medium text-fg">What changes in {toName}</h3>
          {chosen.length === 0 ? (
            <p className="mt-2 text-xs text-fg-2">Pick at least one part to copy.</p>
          ) : loadError ? (
            <p className="mt-2 text-xs text-bad">{loadError}</p>
          ) : !preview ? (
            <div className="mt-2 space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : preview.changes.length === 0 ? (
            <p className="mt-2 text-xs text-fg-2">
              {toName} already matches {from.name} for the parts you picked. Nothing to copy.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-line rounded-[var(--x-radius)] border border-line">
              {preview.changes.map((c) => (
                <li key={c.field} className="px-3 py-2.5">
                  <div className="text-sm font-medium text-fg">{c.label}</div>
                  <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <ChangeList label={`Now in ${toName}`} lines={c.before} />
                    <ChangeList label="After copying" lines={c.after} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {preview && preview.missingSegments.length > 0 ? (
          <div role="alert" className="rounded-[var(--x-radius)] border border-bad/40 bg-bad-soft px-3 py-2.5 text-xs text-fg">
            <p className="font-medium text-bad">
              {toName} is missing {preview.missingSegments.length === 1 ? 'a segment' : 'segments'} these rules use:{' '}
              <span className="font-mono">{preview.missingSegments.join(', ')}</span>
            </p>
            <p className="mt-1 text-fg-2">
              Segments belong to one environment.{' '}
              <Link href={segmentsHref} className="text-fg underline underline-offset-2">
                Create {preview.missingSegments.length === 1 ? 'it' : 'them'} in {toName}
              </Link>{' '}
              with the same key, then copy again. Or untick Rules to copy everything else now.
            </p>
          </div>
        ) : null}

        {preview?.blockedReason ? (
          <p role="note" className="rounded-[var(--x-radius)] border border-line bg-surface px-3 py-2 text-xs text-fg-2">
            {preview.blockedReason}
            {preview.reviewRequired ? '' : ' Ask an admin to copy this for you.'}
          </p>
        ) : null}

        {needsConfirm && preview && !preview.blockedReason && preview.changes.length > 0 && preview.missingSegments.length === 0 ? (
          <label className="flex items-start gap-2 rounded-[var(--x-radius)] border border-line-strong px-3 py-2.5 text-sm text-fg">
            <input
              type="checkbox"
              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--x-fg)]"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>I understand this changes what {toName} users get as soon as I copy it.</span>
          </label>
        ) : null}

        {submitError ? <p className="text-xs text-bad">{submitError}</p> : null}
      </div>
    </Dialog>
  );
}
