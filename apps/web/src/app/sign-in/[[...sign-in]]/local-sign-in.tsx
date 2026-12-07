'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Badge, Button, Card, useToast } from '@x1991/ui';
import { apiFetch } from '@/lib/client-api';
import { BrandMark } from '@/components/site-header';

interface DevIdentityItem {
  key: string;
  user: { id: string; email: string; name: string };
  org: { id: string; slug: string; name: string };
  role: string;
}

export function LocalSignIn() {
  const router = useRouter();
  const toast = useToast();
  const [identities, setIdentities] = useState<DevIdentityItem[] | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ identities: DevIdentityItem[] }>('/api/dev/identities')
      .then((res) => setIdentities(res.identities))
      .catch(() => {
        setError('Sign in with Clerk is required in production.');
        setIdentities([]);
      });
  }, []);

  const signInAs = async (key: string) => {
    setLoading(key);
    try {
      await apiFetch('/api/dev/session', {
        method: 'POST',
        body: JSON.stringify({ key }),
      });
      const next = new URLSearchParams(window.location.search).get('redirect_url');
      router.push(next && next.startsWith('/') && !next.startsWith('//') ? next : '/app');
      router.refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to sign in', 'bad');
    } finally {
      setLoading(null);
    }
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-12">
      <Link href="/" className="mb-6 inline-block text-md">
        <BrandMark />
      </Link>
      <Card className="p-6">
        <h1 className="text-lg font-semibold tracking-tight text-fg">Sign in to Toggle</h1>
        <p className="mt-1 text-sm text-fg-2">
          Choose a local development identity to enter the self-serve workspace.
        </p>

        {error ? (
          <p className="mt-4 rounded-[var(--x-radius)] border border-line bg-surface p-3 text-sm text-fg-2">{error}</p>
        ) : null}

        <div className="mt-5 space-y-2">
          {identities === null ? (
            <p className="text-sm text-fg-3">Loading local identities…</p>
          ) : (
            identities.map((item) => (
              <div
                key={item.key}
                className="flex items-center justify-between gap-3 rounded-[var(--x-radius)] border border-line bg-surface p-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-fg">{item.user.name}</span>
                    <Badge outline>{item.role}</Badge>
                  </div>
                  <p className="truncate text-xs text-fg-3">
                    {item.user.email} · {item.org.name}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={loading !== null}
                  onClick={() => signInAs(item.key)}
                >
                  {loading === item.key ? 'Signing in…' : 'Continue'}
                </Button>
              </div>
            ))
          )}
        </div>
      </Card>
    </main>
  );
}
