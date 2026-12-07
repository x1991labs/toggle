'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, Select, Skeleton, useToast, type Tone } from '@x1991/ui';
import { apiFetch, apiGet, peekApi } from '@/lib/client-api';
import { absoluteTime, relativeTime } from '@/lib/relative-time';
import { integrationsUrl, useWorkspace } from '../workspace-shell';

type Kind = 'webhook' | 'slack';
type EventFilter = 'all' | 'flags' | 'segments' | 'environments';

interface Integration {
  id: string;
  kind: Kind;
  description: string;
  url: string;
  secret_prefix: string | null;
  events: EventFilter[];
  project_id: string | null;
  enabled: boolean;
  disabled_reason: 'manual' | 'failures' | null;
  disabled_at: number | null;
  consecutive_failures: number;
  last_delivery_at: number | null;
  last_success_at: number | null;
  last_status: Delivery['status'] | null;
  created_at: number;
}

interface Delivery {
  id: string;
  event_type: string;
  summary: string;
  status: 'pending' | 'succeeded' | 'retrying' | 'failed';
  attempts: number;
  response_status: number | null;
  duration_ms: number | null;
  error: string | null;
  next_attempt_at: number | null;
  manual: boolean;
  created_at: number;
}

const GROUPS: Array<{ value: Exclude<EventFilter, 'all'>; label: string; hint: string }> = [
  { value: 'flags', label: 'Flag changes', hint: 'On and off, targeting, new, edited and archived flags' },
  { value: 'segments', label: 'Segment changes', hint: 'Segments created, edited or deleted' },
  { value: 'environments', label: 'Environment and key changes', hint: 'Environments and SDK keys' },
];

const MAX_FAILURES = 20;
const MAX_ATTEMPTS = 5;

function eventsLabel(events: EventFilter[]): string {
  if (events.includes('all')) return 'All changes';
  return GROUPS.filter((g) => events.includes(g.value))
    .map((g) => g.label)
    .join(', ');
}

const STATUS: Record<Delivery['status'], { label: string; tone: Tone }> = {
  succeeded: { label: 'Delivered', tone: 'ok' },
  retrying: { label: 'Will retry', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
  pending: { label: 'Sending', tone: 'neutral' },
};

interface FormState {
  mode: 'create' | 'edit';
  kind: Kind;
  id?: string;
  url: string;
  description: string;
  events: EventFilter[];
  projectId: string;
}

export default function IntegrationsPage() {
  const { auth, projects } = useWorkspace();
  const toast = useToast();
  const orgSlug = auth.org?.slug;
  const isAdmin = auth.role === 'admin';
  const listUrl = orgSlug ? integrationsUrl(orgSlug) : '';

  const cached = listUrl && isAdmin ? peekApi<{ integrations: Integration[] }>(listUrl) : undefined;
  const [items, setItems] = useState<Integration[] | null>(() => cached?.integrations ?? null);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState<{ value: string; title: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Integration | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Record<string, Delivery[] | undefined>>({});

  const load = useCallback(async () => {
    if (!listUrl || !isAdmin) return;
    const res = await apiGet<{ integrations: Integration[] }>(listUrl);
    setItems(res.integrations);
  }, [listUrl, isAdmin]);

  useEffect(() => {
    void load().catch((e) => {
      setItems([]);
      toast(e instanceof Error ? e.message : 'Could not load integrations', 'bad');
    });
  }, [load, toast]);

  const loadDeliveries = useCallback(
    async (id: string) => {
      if (!orgSlug) return;
      const res = await apiGet<{ deliveries: Delivery[]; integration: Integration }>(`${integrationsUrl(orgSlug)}/${id}`, 0);
      setDeliveries((d) => ({ ...d, [id]: res.deliveries }));
      setItems((list) => list?.map((i) => (i.id === id ? { ...i, ...res.integration } : i)) ?? list);
    },
    [orgSlug],
  );

  const toggleDeliveries = (id: string) => {
    const next = openId === id ? null : id;
    setOpenId(next);
    if (next) void loadDeliveries(next).catch((e) => toast(e instanceof Error ? e.message : 'Could not load deliveries', 'bad'));
  };

  const projectName = (id: string | null) => (id ? (projects.find((p) => p.id === id)?.name ?? 'A removed project') : 'All projects');

  const openCreate = (kind: Kind) =>
    setForm({ mode: 'create', kind, url: '', description: '', events: kind === 'slack' ? ['flags'] : ['all'], projectId: '' });

  const openEdit = (i: Integration) =>
    setForm({ mode: 'edit', kind: i.kind, id: i.id, url: '', description: i.description, events: i.events, projectId: i.project_id ?? '' });

  const submit = async () => {
    if (!form || !orgSlug) return;
    setSaving(true);
    try {
      const payload = {
        ...(form.url.trim() ? { url: form.url.trim() } : {}),
        description: form.description.trim(),
        events: form.events,
        projectId: form.projectId || null,
      };
      if (form.mode === 'create') {
        const res = await apiFetch<{ integration: Integration; secret?: string }>(integrationsUrl(orgSlug), {
          method: 'POST',
          body: JSON.stringify({ kind: form.kind, ...payload }),
        });
        if (res.secret) setSecret({ value: res.secret, title: 'Webhook added. Copy its signing secret' });
        else toast('Slack channel added. Send a test message to check it.');
        setOpenId(res.integration.id);
        setDeliveries((d) => ({ ...d, [res.integration.id]: [] }));
      } else {
        await apiFetch(`${integrationsUrl(orgSlug)}/${form.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast('Saved');
      }
      setForm(null);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save', 'bad');
    } finally {
      setSaving(false);
    }
  };

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Something went wrong', 'bad');
    } finally {
      setBusy(null);
    }
  };

  const sendTest = (i: Integration) =>
    act(`test:${i.id}`, async () => {
      const { delivery } = await apiFetch<{ delivery: Delivery }>(`${integrationsUrl(orgSlug!)}/${i.id}/test`, { method: 'POST' });
      if (delivery.status === 'succeeded') toast(i.kind === 'slack' ? 'Test message posted' : `Test event delivered (${delivery.response_status})`);
      else toast(`Test failed: ${delivery.error ?? 'no details'}`, 'bad');
      setOpenId(i.id);
      await Promise.all([load(), loadDeliveries(i.id)]);
    });

  const setEnabled = (i: Integration, enabled: boolean) =>
    act(`enable:${i.id}`, async () => {
      await apiFetch(`${integrationsUrl(orgSlug!)}/${i.id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
      toast(enabled ? 'Turned on' : 'Turned off. Nothing will be sent until you turn it back on.');
      await load();
    });

  const rollSecret = (i: Integration) =>
    act(`roll:${i.id}`, async () => {
      const res = await apiFetch<{ secret: string }>(`${integrationsUrl(orgSlug!)}/${i.id}/secret`, { method: 'POST' });
      setSecret({ value: res.secret, title: 'New signing secret' });
      await load();
    });

  const remove = (i: Integration) =>
    act(`delete:${i.id}`, async () => {
      await apiFetch(`${integrationsUrl(orgSlug!)}/${i.id}`, { method: 'DELETE' });
      setConfirmDelete(null);
      toast(i.kind === 'slack' ? 'Slack channel removed' : 'Webhook deleted');
      await load();
    });

  const resend = (i: Integration, d: Delivery) =>
    act(`resend:${d.id}`, async () => {
      const { delivery } = await apiFetch<{ delivery: Delivery }>(
        `${integrationsUrl(orgSlug!)}/${i.id}/deliveries/${d.id}/resend`,
        { method: 'POST' },
      );
      if (delivery.status === 'succeeded') toast('Delivered');
      else toast(`Still failing: ${delivery.error ?? 'no details'}`, 'bad');
      await Promise.all([load(), loadDeliveries(i.id)]);
    });

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-fg">Integrations</h1>
        <p className="max-w-prose text-sm text-fg-2">
          Tell your team about flag changes in Slack, or send them as signed JSON to your own endpoint.
        </p>
      </div>
      {isAdmin && items && items.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => openCreate('slack')}>
            Add Slack channel
          </Button>
          <Button variant="secondary" onClick={() => openCreate('webhook')}>
            Add webhook
          </Button>
        </div>
      ) : null}
    </div>
  );

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-4xl space-y-6">
        {header}
        <EmptyState title="Integrations are set up by admins">
          Ask a workspace admin to connect a Slack channel or a webhook. Once they do, changes to flags show up where your team
          already works.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {header}

      {items === null ? (
        <Card className="divide-y divide-line overflow-hidden">
          {[0, 1].map((n) => (
            <div key={n} className="space-y-2 p-4">
              <Skeleton className="h-5 w-56" />
              <Skeleton className="h-4 w-72 max-w-full" />
            </div>
          ))}
        </Card>
      ) : items.length === 0 ? (
        <EmptyState
          title="Hear about flag changes where you work"
          action={
            <>
              <Button variant="primary" onClick={() => openCreate('slack')}>
                Add Slack channel
              </Button>
              <Button variant="secondary" onClick={() => openCreate('webhook')}>
                Add webhook
              </Button>
            </>
          }
        >
          <p>
            Slack gets a short message each time someone turns a flag on or off, changes targeting, or edits a segment or
            environment, with a link to the flag.
          </p>
          <p className="mt-2">
            Webhooks get a signed JSON request for the same changes, to post deploy notes, update a changelog or start your own
            jobs. See{' '}
            <Link href="/docs/webhooks" className="text-fg underline underline-offset-2">
              how payloads are signed
            </Link>
            .
          </p>
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {items.map((i) => {
            const open = openId === i.id;
            const list = deliveries[i.id];
            const offForFailures = !i.enabled && i.disabled_reason === 'failures';
            return (
              <Card key={i.id} className="overflow-hidden">
                <div className="space-y-3 p-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0 lg:flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge outline>{i.kind === 'slack' ? 'Slack' : 'Webhook'}</Badge>
                        <h2 className="min-w-0 truncate text-sm font-medium text-fg">
                          {i.description || (i.kind === 'slack' ? 'Slack channel' : 'Webhook')}
                        </h2>
                        {i.enabled ? (
                          <Badge tone="ok">On</Badge>
                        ) : offForFailures ? (
                          <Badge tone="bad">Turned off after {MAX_FAILURES} failures</Badge>
                        ) : (
                          <Badge>Off</Badge>
                        )}
                      </div>
                      <p className="mt-1 truncate font-mono text-xs text-fg-2" title={i.url}>
                        {i.url}
                      </p>
                      <p className="mt-1 text-xs text-fg-3">
                        {eventsLabel(i.events)} · {projectName(i.project_id)}
                        {i.kind === 'webhook' && i.secret_prefix ? (
                          <>
                            {' '}
                            · secret <span className="font-mono">{i.secret_prefix}…</span>
                          </>
                        ) : null}
                        {i.last_delivery_at ? (
                          <>
                            {' '}
                            · last sent <span title={absoluteTime(i.last_delivery_at)}>{relativeTime(i.last_delivery_at)}</span>
                            {i.last_status ? ` (${STATUS[i.last_status].label.toLowerCase()})` : ''}
                          </>
                        ) : (
                          ' · nothing sent yet'
                        )}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      <Button size="sm" variant="secondary" disabled={busy === `test:${i.id}`} onClick={() => sendTest(i)}>
                        {busy === `test:${i.id}` ? 'Sending…' : i.kind === 'slack' ? 'Send test message' : 'Send test event'}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => openEdit(i)}>
                        Edit
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy === `enable:${i.id}`} onClick={() => setEnabled(i, !i.enabled)}>
                        {i.enabled ? 'Turn off' : 'Turn on'}
                      </Button>
                      {i.kind === 'webhook' ? (
                        <Button size="sm" variant="ghost" disabled={busy === `roll:${i.id}`} onClick={() => rollSecret(i)}>
                          Roll secret
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" className="text-bad hover:text-bad" onClick={() => setConfirmDelete(i)}>
                        Delete
                      </Button>
                    </div>
                  </div>

                  {offForFailures ? (
                    <p className="rounded-[var(--x-radius)] border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-fg">
                      The last {MAX_FAILURES} deliveries failed, so this was turned off
                      {i.disabled_at ? ` ${relativeTime(i.disabled_at)}` : ''}. Check the errors below, fix the endpoint, then turn it
                      back on.
                    </p>
                  ) : i.enabled && i.consecutive_failures > 0 ? (
                    <p className="text-xs text-warn">
                      {i.consecutive_failures} failed {i.consecutive_failures === 1 ? 'delivery' : 'deliveries'} in a row. It turns off
                      after {MAX_FAILURES}.
                    </p>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => toggleDeliveries(i.id)}
                    aria-expanded={open}
                    className="rounded-[var(--x-radius-sm)] px-1.5 py-1 -ml-1.5 text-xs font-medium text-fg-2 hover:bg-hover hover:text-fg"
                  >
                    {open ? 'Hide deliveries' : 'Show recent deliveries'}
                  </button>
                </div>

                {open ? (
                  <div className="border-t border-line bg-surface">
                    {list === undefined ? (
                      <div className="space-y-2 p-4">
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-4 w-2/3" />
                      </div>
                    ) : list.length === 0 ? (
                      <p className="p-4 text-sm text-fg-2">
                        Nothing sent yet. {i.kind === 'slack' ? 'Send a test message' : 'Send a test event'} to check the connection.
                      </p>
                    ) : (
                      <ul className="divide-y divide-line">
                        {list.map((d) => (
                          <li key={d.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-2.5">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
                                <span className="font-mono text-xs text-fg">{d.event_type}</span>
                                {d.manual ? <span className="text-2xs text-fg-3">{d.event_type === 'integration.test' ? 'test' : 'resent'}</span> : null}
                              </div>
                              <p className="mt-1 truncate text-xs text-fg-2" title={d.summary}>
                                {d.summary}
                              </p>
                              <p className="mt-0.5 text-2xs text-fg-3">
                                <span title={absoluteTime(d.created_at)}>{relativeTime(d.created_at)}</span>
                                {d.response_status ? ` · HTTP ${d.response_status}` : ''}
                                {d.duration_ms !== null ? ` · ${d.duration_ms} ms` : ''}
                                {d.attempts > 1 || d.status === 'retrying' ? ` · attempt ${d.attempts} of ${MAX_ATTEMPTS}` : ''}
                                {d.status === 'retrying' && d.next_attempt_at
                                  ? ` · next try after ${new Date(d.next_attempt_at).toLocaleTimeString(undefined, { timeStyle: 'short' })}`
                                  : ''}
                              </p>
                              {d.error && d.status !== 'succeeded' ? <p className="mt-0.5 text-xs text-bad">{d.error}</p> : null}
                            </div>
                            {d.status !== 'pending' ? (
                              <Button size="sm" variant="ghost" disabled={busy === `resend:${d.id}`} onClick={() => resend(i, d)}>
                                {busy === `resend:${d.id}` ? 'Sending…' : 'Resend'}
                              </Button>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </Card>
            );
          })}
          <p className="text-xs text-fg-3">
            Failed deliveries are retried up to {MAX_ATTEMPTS} times, waiting longer each time.{' '}
            <Link href="/docs/webhooks" className="text-fg-2 underline underline-offset-2 hover:text-fg">
              Payloads, signatures and retries
            </Link>
          </p>
        </div>
      )}

      <Dialog
        open={form !== null}
        onClose={() => setForm(null)}
        width={520}
        title={
          form?.mode === 'edit'
            ? form.kind === 'slack'
              ? 'Edit Slack channel'
              : 'Edit webhook'
            : form?.kind === 'slack'
              ? 'Add a Slack channel'
              : 'Add a webhook'
        }
        description={
          form?.kind === 'slack'
            ? 'In Slack, create an app, turn on Incoming Webhooks and add one for the channel. Paste its URL here.'
            : 'Toggle sends a signed POST request with a JSON body for each change.'
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={saving || !form || (form.mode === 'create' && !form.url.trim()) || form.events.length === 0}
              onClick={submit}
            >
              {saving ? 'Saving…' : form?.mode === 'edit' ? 'Save changes' : form?.kind === 'slack' ? 'Add Slack channel' : 'Add webhook'}
            </Button>
          </>
        }
      >
        {form ? (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field
              label={form.kind === 'slack' ? 'Incoming webhook URL' : 'Endpoint URL'}
              htmlFor="int-url"
              hint={
                form.mode === 'edit'
                  ? 'Leave empty to keep the current URL.'
                  : form.kind === 'slack'
                    ? 'Stored encrypted. Only its last characters are shown afterwards.'
                    : 'Must be https and reachable from the internet.'
              }
            >
              <Input
                id="int-url"
                className="font-mono"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  form.mode === 'edit'
                    ? (items?.find((x) => x.id === form.id)?.url ?? '')
                    : form.kind === 'slack'
                      ? 'https://hooks.slack.com/services/…'
                      : 'https://example.com/toggle-webhook'
                }
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
              />
            </Field>
            <Field label="Description" htmlFor="int-desc">
              <Input
                id="int-desc"
                maxLength={200}
                placeholder={form.kind === 'slack' ? '#releases' : 'Deploy notes'}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </Field>
            <fieldset className="space-y-2">
              <legend className="mb-1.5 text-xs font-medium text-fg">Changes to send</legend>
              <label className="flex items-start gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--x-fg)]"
                  checked={form.events.includes('all')}
                  onChange={(e) => setForm({ ...form, events: e.target.checked ? ['all'] : ['flags'] })}
                />
                <span>
                  All changes
                  <span className="block text-xs text-fg-3">Also projects, members and billing</span>
                </span>
              </label>
              {GROUPS.map((g) => {
                const all = form.events.includes('all');
                return (
                  <label key={g.value} className={`flex items-start gap-2 text-sm ${all ? 'text-fg-3' : 'text-fg'}`}>
                    <input
                      type="checkbox"
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--x-fg)]"
                      disabled={all}
                      checked={all || form.events.includes(g.value)}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          events: e.target.checked
                            ? [...form.events.filter((x) => x !== 'all'), g.value]
                            : form.events.filter((x) => x !== g.value),
                        })
                      }
                    />
                    <span>
                      {g.label}
                      <span className="block text-xs text-fg-3">{g.hint}</span>
                    </span>
                  </label>
                );
              })}
              {form.events.length === 0 ? <p className="text-xs text-bad">Choose at least one kind of change.</p> : null}
            </fieldset>
            <Field label="Project" htmlFor="int-project">
              <Select id="int-project" value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
                <option value="">All projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          </form>
        ) : null}
      </Dialog>

      <Dialog
        open={secret !== null}
        onClose={() => setSecret(null)}
        title={secret?.title ?? ''}
        description="Use it to check the X-Toggle-Signature header on each request. It is shown only this once."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                if (secret) {
                  void navigator.clipboard.writeText(secret.value);
                  toast('Signing secret copied');
                }
              }}
            >
              Copy secret
            </Button>
            <Button variant="primary" onClick={() => setSecret(null)}>
              Done
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="rounded-[var(--x-radius)] border border-line bg-surface p-3 font-mono text-xs break-all text-fg">
            {secret?.value}
          </div>
          <p className="text-xs text-fg-2">
            The header looks like <code className="font-mono text-fg">t=1733480000,v1=…</code>. Compute HMAC-SHA256 of{' '}
            <code className="font-mono text-fg">{'${t}.${body}'}</code> with this secret and compare it with{' '}
            <code className="font-mono text-fg">v1</code>.{' '}
            <Link href="/docs/webhooks" className="text-fg underline underline-offset-2">
              Example code
            </Link>
          </p>
        </div>
      </Dialog>

      <Dialog
        open={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        title={confirmDelete?.kind === 'slack' ? 'Remove this Slack channel?' : 'Delete this webhook?'}
        description="Nothing more will be sent to it, and its delivery history is deleted. To pause it instead, turn it off."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={busy === `delete:${confirmDelete?.id}`}
              onClick={() => confirmDelete && remove(confirmDelete)}
            >
              {confirmDelete?.kind === 'slack' ? 'Remove channel' : 'Delete webhook'}
            </Button>
          </>
        }
      />
    </div>
  );
}
