'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, Dialog, EmptyState, Field, Skeleton, Tabs, Textarea, useToast, type Tone } from '@x1991/ui';
import { ApiClientError, apiFetch, apiGet, peekApi } from '@/lib/client-api';
import { absoluteTime, relativeTime } from '@/lib/relative-time';
import { ChangeDiff, changeRequestsUrl, type ChangeRequestItem } from '@/components/flag-detail/review-dialog';
import { useWorkspace } from '../workspace-shell';

type View = 'waiting' | 'mine' | 'all';

interface ListResponse {
  requests: ChangeRequestItem[];
  nextBefore: number | null;
  counts: { waiting: number; mine: number; pending: number };
}

const PAGE_SIZE = 30;

const STATUS: Record<ChangeRequestItem['status'], { label: string; tone: Tone }> = {
  pending: { label: 'Waiting for review', tone: 'warn' },
  approved: { label: 'Approved', tone: 'ok' },
  applied: { label: 'Approved and live', tone: 'ok' },
  rejected: { label: 'Rejected', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  stale: { label: 'Out of date', tone: 'neutral' },
  failed: { label: 'Couldn’t apply', tone: 'bad' },
};

const listUrl = (org: string, view: View, before?: number) =>
  changeRequestsUrl(org, { view, ...(before ? { before, limit: PAGE_SIZE } : { limit: PAGE_SIZE }) });

export default function ReviewsPage() {
  const { auth, refreshReviewCount } = useWorkspace();
  const toast = useToast();
  const org = auth.org?.slug ?? '';
  const onTeam = auth.org?.plan.id === 'team';
  const isAdmin = auth.role === 'admin';

  const [linked, setLinked] = useState<string | null>(null);
  const [view, setView] = useState<View>('waiting');
  const cached = org ? peekApi<ListResponse>(listUrl(org, view)) : undefined;
  const [data, setData] = useState<ListResponse | null>(cached ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'approve' | 'reject'; request: ChangeRequestItem } | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  /** The request was closed while the dialog was open (stale, failed, or reviewed by someone else). */
  const [dialogDone, setDialogDone] = useState(false);
  const scrolled = useRef(false);

  // A link from a flag page (?request=<id>) opens All and scrolls to that request.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('request');
    if (id) {
      setLinked(id);
      setView('all');
    }
  }, []);

  const load = useCallback(async () => {
    if (!org) return;
    setError(null);
    const url = listUrl(org, view);
    const hit = peekApi<ListResponse>(url);
    if (hit) setData(hit);
    try {
      setData(await apiGet<ListResponse>(url, 0));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t load change requests');
    }
  }, [org, view]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!linked || scrolled.current || !data) return;
    const node = document.getElementById(`cr-${linked}`);
    if (node) {
      scrolled.current = true;
      node.scrollIntoView({ block: 'center' });
    }
  }, [linked, data]);

  const loadMore = async () => {
    if (!data?.nextBefore) return;
    setLoadingMore(true);
    try {
      const more = await apiGet<ListResponse>(listUrl(org, view, data.nextBefore), 0);
      setData({ ...more, requests: [...data.requests, ...more.requests] });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Couldn’t load more', 'bad');
    } finally {
      setLoadingMore(false);
    }
  };

  const afterAction = async () => {
    await load();
    refreshReviewCount();
  };

  const openDialog = (mode: 'approve' | 'reject', request: ChangeRequestItem) => {
    setComment('');
    setDialogError(null);
    setDialogDone(false);
    setDialog({ mode, request });
  };

  const submitReview = async () => {
    if (!dialog) return;
    const { mode, request } = dialog;
    if (mode === 'reject' && !comment.trim()) {
      setDialogError('Add a comment so the author knows what to change.');
      return;
    }
    setBusy(request.id);
    setDialogError(null);
    try {
      await apiFetch(`/api/orgs/${org}/change-requests/${request.id}/${mode}`, {
        method: 'POST',
        body: JSON.stringify(comment.trim() ? { comment: comment.trim() } : {}),
      });
      setDialog(null);
      toast(
        mode === 'approve'
          ? `Approved. ${request.flag.key} is live in ${request.environment.name}.`
          : `Rejected. ${request.requester.name} can see your comment.`,
      );
      await afterAction();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong. Try again.';
      // Stale and failed requests are closed now; show why and refresh the list behind the dialog.
      setDialogError(message);
      if (
        err instanceof ApiClientError &&
        ['change_request_stale', 'change_request_failed', 'change_request_closed', 'not_found'].includes(err.code)
      ) {
        setDialogDone(true);
      }
      await afterAction();
    } finally {
      setBusy(null);
    }
  };

  const cancelRequest = async (request: ChangeRequestItem) => {
    setBusy(request.id);
    try {
      await apiFetch(`/api/orgs/${org}/change-requests/${request.id}/cancel`, { method: 'POST' });
      toast('Request cancelled');
      await afterAction();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Couldn’t cancel the request', 'bad');
    } finally {
      setBusy(null);
    }
  };

  const counts = data?.counts;
  const requests = data?.requests ?? [];

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-fg">Reviews</h1>
        <p className="text-sm text-fg-2">
          Changes to environments that need a review wait here until someone other than the author approves them.
        </p>
      </div>

      <div className="overflow-x-auto">
        <Tabs
          value={view}
          onChange={(v) => {
            setLinked(null);
            setView(v);
          }}
          className="min-w-max"
          items={[
            { value: 'waiting', label: 'Waiting for you', count: counts?.waiting },
            // Your requests still waiting; the tab itself lists all of yours.
            { value: 'mine', label: 'Yours', count: counts?.mine ? counts.mine : undefined },
            { value: 'all', label: 'All' },
          ]}
        />
      </div>

      {error ? (
        <Card className="p-5">
          <p className="text-sm text-bad">{error}</p>
          <Button className="mt-3" size="sm" variant="secondary" onClick={() => void load()}>
            Try again
          </Button>
        </Card>
      ) : !data ? (
        <div className="space-y-3">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      ) : requests.length === 0 ? (
        <Empty view={view} onTeam={onTeam} isAdmin={isAdmin} />
      ) : (
        <ul className="space-y-3">
          {requests.map((r) => (
            <li key={r.id} id={`cr-${r.id}`}>
              <RequestCard
                request={r}
                highlighted={r.id === linked}
                busy={busy === r.id}
                onApprove={() => openDialog('approve', r)}
                onReject={() => openDialog('reject', r)}
                onCancel={() => void cancelRequest(r)}
              />
            </li>
          ))}
        </ul>
      )}

      {data?.nextBefore ? (
        <div className="flex justify-center">
          <Button variant="secondary" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? 'Loading…' : 'Show older requests'}
          </Button>
        </div>
      ) : null}

      <Dialog
        open={dialog !== null}
        onClose={() => setDialog(null)}
        width={520}
        title={
          dialog
            ? dialog.mode === 'approve'
              ? `Approve and publish to ${dialog.request.environment.name}?`
              : `Reject ${dialog.request.requester.name}’s change?`
            : ''
        }
        description={
          dialog
            ? dialog.mode === 'approve'
              ? dialog.request.outdated
                ? `${dialog.request.environment.name} changed after this was made, so approving marks it out of date and changes nothing.`
                : `${dialog.request.title}. This goes live in ${dialog.request.environment.name} as soon as you approve it.`
              : 'Nothing changes. Tell them what to fix so they can submit it again.'
            : undefined
        }
        footer={
          dialogDone ? (
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button
                variant={dialog?.mode === 'reject' ? 'danger' : 'primary'}
                disabled={!dialog || busy === dialog.request.id || (dialog.mode === 'reject' && !comment.trim())}
                onClick={() => void submitReview()}
              >
                {dialog && busy === dialog.request.id
                  ? dialog.mode === 'approve'
                    ? 'Publishing…'
                    : 'Rejecting…'
                  : dialog?.mode === 'approve'
                    ? 'Approve and publish'
                    : 'Reject'}
              </Button>
            </>
          )
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!dialogDone) void submitReview();
          }}
        >
          <Field
            label={dialog?.mode === 'reject' ? 'Comment' : 'Comment (optional)'}
            htmlFor="review-comment"
            error={dialogError ?? undefined}
          >
            <Textarea
              id="review-comment"
              disabled={dialogDone}
              rows={3}
              maxLength={2000}
              autoFocus
              placeholder={dialog?.mode === 'reject' ? 'e.g. Let’s wait until the launch email goes out.' : 'e.g. Looks good.'}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </Field>
        </form>
      </Dialog>
    </div>
  );
}

function Empty({ view, onTeam, isAdmin }: { view: View; onTeam: boolean; isAdmin: boolean }) {
  const { activeProject } = useWorkspace();
  const envHref = `/app/projects/${activeProject?.slug ?? 'default'}/environments`;
  if (!onTeam) {
    return (
      <EmptyState
        title="Change approvals are part of the Team plan"
        action={
          isAdmin ? (
            <Link href="/app/settings" className="text-sm text-fg underline underline-offset-2">
              See plans
            </Link>
          ) : null
        }
      >
        With Team, an admin can mark an environment such as Production as needing a review. Changes there are then
        submitted as requests and go live only when a teammate approves them. Turning a flag off always works right away.
      </EmptyState>
    );
  }
  if (view === 'waiting') {
    return (
      <EmptyState
        title="Nothing waiting for you"
        action={
          isAdmin ? (
            <Link href={envHref} className="text-sm text-fg underline underline-offset-2">
              Choose which environments need a review
            </Link>
          ) : null
        }
      >
        When a teammate submits a change to an environment that needs a review, it shows up here. Approving publishes
        it; rejecting sends it back with your comment.
      </EmptyState>
    );
  }
  if (view === 'mine') {
    return (
      <EmptyState title="You haven’t asked for any reviews">
        When you change a flag in an environment that needs a review, Save becomes Submit for review. Your requests and
        what happened to them show up here.
      </EmptyState>
    );
  }
  return (
    <EmptyState
      title="No change requests yet"
      action={
        isAdmin ? (
          <Link href={envHref} className="text-sm text-fg underline underline-offset-2">
            Choose which environments need a review
          </Link>
        ) : null
      }
    >
      Requests from everyone in the workspace show up here, open or closed.
    </EmptyState>
  );
}

function RequestCard({
  request: r,
  highlighted,
  busy,
  onApprove,
  onReject,
  onCancel,
}: {
  request: ChangeRequestItem;
  highlighted: boolean;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  onCancel: () => void;
}) {
  const status = STATUS[r.status];
  const pending = r.status === 'pending';
  const flagHref = `/app/projects/${encodeURIComponent(r.project.slug)}/flags/${encodeURIComponent(r.flag.key)}`;
  const reviewedWhen = r.reviewedAt ? relativeTime(r.reviewedAt) : null;

  return (
    <Card className={`p-4 sm:p-5 ${highlighted ? 'ring-2 ring-[var(--x-line-strong)]' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-md font-medium text-fg [overflow-wrap:anywhere]">{r.title}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-2">
            {r.flag.archived ? (
              <span className="font-mono text-fg">{r.flag.key}</span>
            ) : (
              <Link href={flagHref} className="font-mono text-fg underline-offset-2 hover:underline">
                {r.flag.key}
              </Link>
            )}
            <Badge outline>{r.environment.name}</Badge>
            <span>
              {r.requester.name} ·{' '}
              <time dateTime={new Date(r.createdAt).toISOString()} title={absoluteTime(r.createdAt)}>
                {relativeTime(r.createdAt)}
              </time>
            </span>
            <span className="text-fg-3">{r.project.name}</span>
          </p>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>

      {r.description ? (
        <p className="mt-3 text-sm leading-relaxed whitespace-pre-line text-fg-2 [overflow-wrap:anywhere]">{r.description}</p>
      ) : null}

      {pending && r.outdated ? (
        <p role="note" className="mt-3 rounded-[var(--x-radius)] border border-line bg-surface px-3 py-2 text-xs text-fg-2">
          {r.environment.name} changed after this was made, so it can’t be applied as it is. Ask {r.requester.name} to
          submit it again.
        </p>
      ) : null}

      <div className="mt-3">
        <ChangeDiff
          changes={r.changes}
          envName={r.environment.name}
          beforeLabel={pending ? `Now in ${r.environment.name}` : 'Before'}
          afterLabel={pending ? 'After approval' : 'Proposed'}
        />
      </div>

      {r.reviewer && (r.status === 'applied' || r.status === 'rejected' || r.status === 'approved' || r.status === 'failed') ? (
        <p className="mt-3 text-xs text-fg-2">
          {r.status === 'rejected' ? 'Rejected' : 'Approved'} by {r.reviewer.name}
          {reviewedWhen ? ` ${reviewedWhen}` : ''}
          {r.reviewComment ? (
            <>
              : <span className="text-fg [overflow-wrap:anywhere]">“{r.reviewComment}”</span>
            </>
          ) : null}
        </p>
      ) : null}
      {(r.status === 'stale' || r.status === 'failed') && r.error ? (
        <p className="mt-2 text-xs text-fg-2 [overflow-wrap:anywhere]">{r.error}</p>
      ) : null}

      {pending ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-fg-3">
            {r.canReview ? (r.outdated ? 'Approving will mark it out of date and change nothing.' : null) : r.reviewBlockedReason}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {r.canCancel ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
                {busy ? 'Cancelling…' : 'Cancel request'}
              </Button>
            ) : null}
            {r.canReview ? (
              <>
                <Button size="sm" variant="ghost" disabled={busy} onClick={onReject}>
                  Reject…
                </Button>
                {/* The red primary is kept for the dialog's "Approve and publish", one per screen. */}
                <Button size="sm" variant="secondary" disabled={busy} onClick={onApprove}>
                  Approve…
                </Button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
