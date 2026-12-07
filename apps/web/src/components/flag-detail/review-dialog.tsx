'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ClipboardCheck } from 'lucide-react';
import type { Variation } from '@x1991/toggle-engine';
import { Button, Dialog, Field, Input, Skeleton, Textarea } from '@x1991/ui';
import { apiFetch, apiGet } from '@/lib/client-api';
import {
  changeHeadline,
  describeProposedChange,
  type ProposedChange,
  type ReviewChange,
} from '@/lib/change-request-describe';
import type { TargetingShape } from '@/lib/flag-describe';
import { absoluteTime, relativeTime } from '@/lib/relative-time';

/** A change request as the API returns it. */
export interface ChangeRequestItem {
  id: string;
  status: 'pending' | 'approved' | 'applied' | 'rejected' | 'cancelled' | 'stale' | 'failed';
  title: string;
  description: string;
  headline: string;
  project: { id: string; slug: string; name: string };
  environment: { id: string; key: string; name: string; isProtected: boolean; requiresReview: boolean; reviewEnforced: boolean };
  flag: { id: string; key: string; name: string; archived: boolean };
  change: ProposedChange;
  changes: ReviewChange[];
  baseVersion: number;
  currentVersion: number | null;
  outdated: boolean;
  requester: { id: string; email: string; name: string };
  reviewer: { id: string; email: string; name: string } | null;
  reviewComment: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  reviewedAt: number | null;
  appliedAt: number | null;
  canReview: boolean;
  reviewBlockedReason: string | null;
  canCancel: boolean;
}

export const changeRequestsUrl = (
  org: string,
  params: Record<string, string | number | undefined> = {},
): string => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return `/api/orgs/${org}/change-requests${s ? `?${s}` : ''}`;
};

function Lines({ label, lines }: { label: string; lines: string[] }) {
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

/** Before and after, part by part, in plain words. */
export function ChangeDiff({
  changes,
  envName,
  afterLabel = 'After approval',
  beforeLabel,
}: {
  changes: ReviewChange[];
  envName: string;
  afterLabel?: string;
  beforeLabel?: string;
}) {
  if (changes.length === 0) return <p className="text-xs text-fg-2">No differences from what’s live in {envName}.</p>;
  return (
    <ul className="divide-y divide-line rounded-[var(--x-radius)] border border-line">
      {changes.map((c) => (
        <li key={c.field} className="px-3 py-2.5">
          <div className="text-sm font-medium text-fg">{c.label}</div>
          <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Lines label={beforeLabel ?? `Now in ${envName}`} lines={c.before} />
            <Lines label={afterLabel} lines={c.after} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** A short banner for the flag page when the current environment needs reviews. */
export function ReviewRequiredNotice({ envName }: { envName: string }) {
  return (
    <div
      role="note"
      className="flex items-start gap-2 rounded-[var(--x-radius)] border border-line bg-surface px-3 py-2 text-xs leading-relaxed text-fg-2"
    >
      <ClipboardCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-3" aria-hidden="true" />
      <p>
        <span className="font-medium text-fg">Changes to {envName} need a review.</span> Submit your edits and a teammate
        approves them before they go live. Turning the flag off works right away.
      </p>
    </div>
  );
}

interface FlagDetailResponse {
  flag: { key: string; variations: Variation[] };
  configs: Array<{
    env_key: string;
    enabled: boolean;
    off_variation: string;
    default_serve: TargetingShape['defaultServe'];
    targets: TargetingShape['targets'];
    rules: TargetingShape['rules'];
    prerequisites: TargetingShape['prerequisites'];
  }>;
}

/**
 * Shows what would change, takes an optional title and description, and posts
 * the change request. `change` is the same body the flag page would PUT.
 */
export function SubmitForReviewDialog({
  open,
  onClose,
  orgSlug,
  projectSlug,
  flagKey,
  envKey,
  envName,
  change,
  onSubmitted,
}: {
  open: boolean;
  onClose: () => void;
  orgSlug: string;
  projectSlug: string;
  flagKey: string;
  envKey: string;
  envName: string;
  change: ProposedChange;
  onSubmitted: (request: ChangeRequestItem) => void;
}) {
  const [detail, setDetail] = useState<FlagDetailResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setDetail(null);
    setLoadError(null);
    setError(null);
    apiGet<FlagDetailResponse>(`/api/orgs/${orgSlug}/projects/${projectSlug}/flags/${flagKey}`, 0)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Couldn’t load what’s live now');
      });
    return () => {
      cancelled = true;
    };
  }, [open, orgSlug, projectSlug, flagKey]);

  useEffect(() => {
    if (open) {
      setTitle('');
      setDescription('');
    }
  }, [open, envKey]);

  const { changes, headline } = useMemo(() => {
    const cfg = detail?.configs.find((c) => c.env_key === envKey);
    if (!detail || !cfg) return { changes: null, headline: '' };
    const current: TargetingShape = {
      enabled: cfg.enabled,
      offVariation: cfg.off_variation,
      defaultServe: cfg.default_serve,
      targets: cfg.targets ?? {},
      rules: cfg.rules ?? [],
      prerequisites: cfg.prerequisites ?? [],
    };
    return {
      changes: describeProposedChange(current, change, detail.flag.variations),
      headline: changeHeadline(current, change, flagKey),
    };
  }, [detail, envKey, change, flagKey]);

  const canSubmit = !!changes && changes.length > 0 && !submitting;

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch<{ request: ChangeRequestItem }>(
        `/api/orgs/${orgSlug}/projects/${projectSlug}/flags/${flagKey}/environments/${envKey}/change-requests`,
        {
          method: 'POST',
          body: JSON.stringify({ change, title: title.trim() || undefined, description: description.trim() || undefined }),
        },
      );
      onSubmitted(res.request);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t submit the request. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={600}
      title={`Submit for review in ${envName}`}
      description={`Nothing changes in ${envName} until a teammate approves it. Approving publishes it right away.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep editing
          </Button>
          <Button variant="primary" disabled={!canSubmit} onClick={() => void submit()}>
            {submitting ? 'Submitting…' : 'Submit for review'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) void submit();
        }}
      >
        <section aria-live="polite" aria-busy={!changes && !loadError}>
          <h3 className="mb-2 text-xs font-medium text-fg">What changes in {envName}</h3>
          {loadError ? (
            <p className="text-xs text-bad">{loadError}</p>
          ) : !changes ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : changes.length === 0 ? (
            <p className="text-xs text-fg-2">This matches what’s live in {envName}, so there’s nothing to review.</p>
          ) : (
            <ChangeDiff changes={changes} envName={envName} />
          )}
        </section>
        <Field label="Title" htmlFor="cr-title" hint="Optional. Reviewers see this first.">
          <Input
            id="cr-title"
            maxLength={120}
            placeholder={headline || 'What this change does'}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field label="Why" htmlFor="cr-description" hint="Optional. Context helps the reviewer say yes quickly.">
          <Textarea
            id="cr-description"
            maxLength={2000}
            rows={3}
            placeholder="e.g. Launching to Pro accounts first, the support team knows."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        {error ? <p className="text-xs text-bad">{error}</p> : null}
      </form>
    </Dialog>
  );
}

/** Pending requests for one flag in one environment, with links to Reviews. Renders nothing when there are none. */
export function PendingRequestsForFlag({
  orgSlug,
  projectSlug,
  flagKey,
  envKey,
}: {
  orgSlug: string;
  projectSlug: string;
  flagKey: string;
  envKey: string;
}) {
  const [items, setItems] = useState<ChangeRequestItem[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGet<{ requests: ChangeRequestItem[] }>(
      changeRequestsUrl(orgSlug, { project: projectSlug, flag: flagKey, env: envKey, status: 'pending', limit: 20 }),
    )
      .then((res) => {
        if (!cancelled) setItems(res.requests);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [orgSlug, projectSlug, flagKey, envKey]);

  if (!items || items.length === 0) return null;
  return (
    <section className="rounded-[var(--x-radius)] border border-line" aria-label="Changes waiting for review">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h3 className="text-xs font-medium text-fg">
          {items.length === 1 ? '1 change waiting for review' : `${items.length} changes waiting for review`}
        </h3>
        <Link href="/app/reviews" className="text-xs text-fg-2 underline underline-offset-2 hover:text-fg">
          Open Reviews
        </Link>
      </div>
      <ul className="divide-y divide-line">
        {items.map((r) => (
          <li key={r.id}>
            <Link
              href={`/app/reviews?request=${encodeURIComponent(r.id)}`}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2 hover:bg-hover"
            >
              <span className="min-w-0 truncate text-sm text-fg">{r.title}</span>
              <span className="text-2xs whitespace-nowrap text-fg-3" title={absoluteTime(r.createdAt)}>
                {r.requester.name} · {relativeTime(r.createdAt)}
                {r.outdated ? ' · out of date' : ''}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
