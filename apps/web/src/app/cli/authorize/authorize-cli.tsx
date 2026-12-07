'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useOrganizationList } from '@clerk/nextjs';
import { Badge, Button, Card, Field, Input, Select, Skeleton } from '@x1991/ui';
import { ApiClientError, apiFetch } from '@/lib/client-api';
import { BrandMark } from '@/components/site-header';

interface Me {
  authenticated: boolean;
  user?: { id: string; email: string; name: string };
  org?: { id: string; slug: string; name: string } | null;
  role?: 'admin' | 'member' | 'viewer' | null;
}

interface DeviceRequest {
  request: {
    userCode: string;
    clientName: string;
    status: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired';
    expiresAt: number;
  };
  org: { slug: string; name: string } | null;
  role: 'admin' | 'member' | 'viewer' | null;
}

type View =
  | { kind: 'loading' }
  | { kind: 'enter'; error?: string }
  | { kind: 'review'; data: DeviceRequest; me: Me }
  | { kind: 'done'; decision: 'approve' | 'deny'; org: string };

const ROLE_WORDS: Record<string, string> = {
  admin: 'admin: can change anything, including billing and tokens',
  member: 'member: can change flags, segments and environments',
  viewer: 'viewer: can read, not change',
};

export function AuthorizeCli({ code, clerkEnabled }: { code: string; clerkEnabled: boolean }) {
  const router = useRouter();
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [typed, setTyped] = useState(code);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const me = await apiFetch<Me>('/api/auth/me');
    if (!me.authenticated) {
      const back = `${window.location.pathname}${window.location.search}`;
      window.location.replace(`/sign-in?redirect_url=${encodeURIComponent(back)}`);
      return;
    }
    if (!code) {
      setView({ kind: 'enter' });
      return;
    }
    try {
      const data = await apiFetch<Omit<DeviceRequest, 'request'> & { request: DeviceRequest['request'] | null; message: string | null }>(
        `/api/cli/authorize?code=${encodeURIComponent(code)}`,
      );
      if (!data.request) {
        setView({ kind: 'enter', error: data.message ?? 'No sign-in is waiting for that code.' });
        return;
      }
      setView({ kind: 'review', data: { ...data, request: data.request }, me });
    } catch (err) {
      setView({ kind: 'enter', error: err instanceof Error ? err.message : 'Could not find that sign-in' });
    }
  }, [code]);

  useEffect(() => {
    void load().catch(() => setView({ kind: 'enter', error: 'Could not reach Toggle. Check your connection and reload.' }));
  }, [load]);

  const decide = async (decision: 'approve' | 'deny') => {
    if (view.kind !== 'review') return;
    setBusy(decision);
    setError(null);
    try {
      await apiFetch('/api/cli/authorize', {
        method: 'POST',
        body: JSON.stringify({ code: view.data.request.userCode, decision }),
      });
      setView({ kind: 'done', decision, org: view.data.org?.name ?? 'your workspace' });
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 409 || err.status === 410)) {
        await load();
      }
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(null);
    }
  };

  let body: ReactNode;
  if (view.kind === 'loading') {
    body = (
      <div className="space-y-3">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  } else if (view.kind === 'enter') {
    body = (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const next = typed.trim();
          if (next) router.replace(`/cli/authorize?code=${encodeURIComponent(next)}`);
        }}
      >
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-fg">Sign in to the Toggle CLI</h1>
          <p className="mt-1 text-sm text-fg-2">Enter the code shown in your terminal after running <code className="font-mono text-xs">toggle login</code>.</p>
        </div>
        {view.error ? (
          <p role="alert" className="rounded-[var(--x-radius)] border border-line bg-surface p-3 text-sm text-fg-2">
            {view.error}
          </p>
        ) : null}
        <Field label="Code" htmlFor="cli-code">
          <Input
            id="cli-code"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            placeholder="ABCD-EFGH"
            className="font-mono uppercase tracking-widest"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" className="w-full" disabled={!typed.trim()}>
          Continue
        </Button>
      </form>
    );
  } else if (view.kind === 'done') {
    body = (
      <div className="space-y-2">
        <h1 className="text-lg font-semibold tracking-tight text-fg">
          {view.decision === 'approve' ? 'You can go back to your terminal' : 'Sign-in denied'}
        </h1>
        <p className="text-sm text-fg-2">
          {view.decision === 'approve'
            ? `The CLI now has a personal token for ${view.org}. You can revoke it any time in Settings > API tokens.`
            : 'The CLI was not given access. If you did not start this sign-in, nothing else needs doing.'}
        </p>
        <div className="pt-2">
          <Link href="/app/settings" className="text-sm text-fg underline underline-offset-2">
            Open API tokens
          </Link>
        </div>
      </div>
    );
  } else {
    const { request, org, role } = view.data;
    const pending = request.status === 'pending';
    body = (
      <div className="space-y-5">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-fg">Sign in to the Toggle CLI</h1>
          <p className="mt-1 text-sm text-fg-2">Check that this code matches the one in your terminal.</p>
        </div>
        <div className="rounded-[var(--x-radius)] border border-line bg-surface px-4 py-3 text-center font-mono text-2xl tracking-[0.2em] text-fg">
          {request.userCode}
        </div>
        <dl className="space-y-3 text-sm">
          <div>
            <dt className="text-xs text-fg-3">Device</dt>
            <dd className="mt-0.5 break-words text-fg">{request.clientName || 'Unnamed device'}</dd>
          </div>
          <div>
            <dt className="text-xs text-fg-3">Workspace it gets access to</dt>
            <dd className="mt-0.5 flex flex-wrap items-center gap-2 text-fg">
              <span className="break-words">{org?.name ?? 'No workspace selected'}</span>
              {role ? <Badge outline>{role}</Badge> : null}
            </dd>
            {clerkEnabled ? <ClerkOrgSwitch currentSlug={org?.slug ?? null} onSwitched={load} /> : null}
          </div>
          <div>
            <dt className="text-xs text-fg-3">Signed in as</dt>
            <dd className="mt-0.5 break-words text-fg">{view.me.user?.email || view.me.user?.name}</dd>
          </div>
        </dl>
        {pending ? (
          <>
            <p className="text-xs leading-relaxed text-fg-2">
              Approving creates a personal API token that acts as you{role ? `, as ${ROLE_WORDS[role]}` : ''}. It stops
              working if you leave the workspace, and you can revoke it in Settings &gt; API tokens.
            </p>
            {error ? (
              <p role="alert" className="text-xs text-bad">
                {error}
              </p>
            ) : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" disabled={busy !== null} onClick={() => decide('deny')}>
                {busy === 'deny' ? 'Denying…' : 'Deny'}
              </Button>
              <Button variant="primary" disabled={busy !== null || !org} onClick={() => decide('approve')}>
                {busy === 'approve' ? 'Approving…' : 'Approve and sign in'}
              </Button>
            </div>
          </>
        ) : (
          <p role="alert" className="rounded-[var(--x-radius)] border border-line bg-surface p-3 text-sm text-fg-2">
            {request.status === 'expired'
              ? 'This code has expired. Run `toggle login` again to get a new one.'
              : 'This code was already used. Run `toggle login` again if you need to sign in.'}
          </p>
        )}
      </div>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-12">
      <Link href="/" aria-label="Toggle home" className="mb-6 inline-block self-start text-md">
        <BrandMark />
      </Link>
      <Card className="p-6">{body}</Card>
    </main>
  );
}

/** Lets someone in several Clerk organisations choose which one the CLI gets. */
function ClerkOrgSwitch({ currentSlug, onSwitched }: { currentSlug: string | null; onSwitched: () => Promise<void> }) {
  const { isLoaded, setActive, userMemberships } = useOrganizationList({ userMemberships: { pageSize: 50 } });
  const [switching, setSwitching] = useState(false);
  const orgs = isLoaded ? userMemberships.data ?? [] : [];
  if (!isLoaded || orgs.length < 2) return null;
  const current = orgs.find((m) => m.organization.slug === currentSlug)?.organization.id ?? '';
  return (
    <Field label="Switch workspace" htmlFor="cli-org" className="mt-2">
      <Select
        id="cli-org"
        value={current}
        disabled={switching}
        onChange={async (e) => {
          setSwitching(true);
          try {
            await setActive({ organization: e.target.value });
            await onSwitched();
          } finally {
            setSwitching(false);
          }
        }}
      >
        {current ? null : <option value="">Choose a workspace</option>}
        {orgs.map((m) => (
          <option key={m.organization.id} value={m.organization.id}>
            {m.organization.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}
