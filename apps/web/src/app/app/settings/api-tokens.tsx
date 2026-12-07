'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, Dialog, Field, Input, Segmented, Select, Skeleton, useToast } from '@x1991/ui';
import { apiFetch, apiGet } from '@/lib/client-api';

type Role = 'admin' | 'member' | 'viewer';

interface ApiToken {
  id: string;
  kind: 'personal' | 'service';
  name: string;
  role: Role | null;
  token_prefix: string;
  user_id: string | null;
  user_email: string | null;
  user_name: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
}

const EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'No expiry' },
];

function formatDate(ms: number | null, empty: string): string {
  if (ms === null) return empty;
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatLastUsed(ms: number | null): string {
  if (ms === null) return 'Never';
  const minutes = Math.floor((Date.now() - ms) / 60_000);
  if (minutes < 2) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return formatDate(ms, 'Never');
}

export function ApiTokensSection({ org, role, userId }: { org: string; role: Role | null; userId: string }) {
  const toast = useToast();
  const url = `/api/orgs/${org}/tokens`;
  const isAdmin = role === 'admin';

  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'personal' | 'service'>('personal');
  const [serviceRole, setServiceRole] = useState<Role>('viewer');
  const [expiry, setExpiry] = useState('90');
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<{ secret: string; name: string } | null>(null);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const [busyRevoke, setBusyRevoke] = useState(false);

  const load = useCallback(async () => {
    const res = await apiGet<{ tokens: ApiToken[] }>(url, 0);
    setTokens(res.tokens);
  }, [url]);

  useEffect(() => {
    void load().catch((e) => toast(e instanceof Error ? e.message : 'Could not load API tokens', 'bad'));
  }, [load, toast]);

  const openCreate = () => {
    setName('');
    setKind('personal');
    setServiceRole('viewer');
    setExpiry('90');
    setCreateOpen(true);
  };

  const create = async () => {
    setCreating(true);
    try {
      const body = {
        kind,
        name: name.trim(),
        expiresInDays: expiry === 'never' ? null : Number(expiry),
        ...(kind === 'service' ? { role: serviceRole } : {}),
      };
      const res = await apiFetch<{ secret: string; token: ApiToken }>(url, { method: 'POST', body: JSON.stringify(body) });
      setCreateOpen(false);
      setRevealed({ secret: res.secret, name: res.token.name });
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create the token', 'bad');
    } finally {
      setCreating(false);
    }
  };

  const revoke = async () => {
    if (!revoking) return;
    setBusyRevoke(true);
    try {
      await apiFetch(`${url}/${revoking.id}`, { method: 'DELETE' });
      toast(`Revoked "${revoking.name}". Anything using it now gets 401.`);
      setRevoking(null);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not revoke the token', 'bad');
    } finally {
      setBusyRevoke(false);
    }
  };

  const copy = () => {
    if (!revealed) return;
    void navigator.clipboard.writeText(revealed.secret).then(
      () => toast('Token copied'),
      () => toast('Could not copy. Select the token and copy it by hand.', 'bad'),
    );
  };

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0 max-w-xl">
          <h2 className="text-base font-medium text-fg">API tokens</h2>
          <p className="text-xs text-fg-2">
            Let scripts, CI, the Toggle CLI and AI agents use the management API without a browser.{' '}
            <Link href="/docs/api-tokens" className="underline underline-offset-2 hover:text-fg">
              How tokens work
            </Link>
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={openCreate}>
          Create token
        </Button>
      </div>

      {tokens === null ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-1/3" />
        </div>
      ) : tokens.length === 0 ? (
        <div className="px-4 py-6">
          <p className="text-sm text-fg">No API tokens yet.</p>
          <p className="mt-1 text-xs text-fg-2">
            {isAdmin
              ? 'Create a personal token for your own scripts, or a service token for CI.'
              : 'Create a personal token for your own scripts. It can do what you can do here, nothing more.'}
          </p>
        </div>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-line bg-surface text-2xs font-medium text-fg-3">
                <th className="px-4 py-2">Name</th>
                <th className="px-4 py-2">Kind</th>
                <th className="px-4 py-2">Role</th>
                <th className="px-4 py-2">Created</th>
                <th className="px-4 py-2">Last used</th>
                <th className="px-4 py-2">Expires</th>
                <th className="px-4 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => {
                const mine = t.kind === 'personal' && t.user_id === userId;
                return (
                  <tr key={t.id} className="border-b border-line last:border-b-0">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-fg">{t.name}</div>
                      <div className="font-mono text-2xs text-fg-3">{t.token_prefix}…</div>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-fg-2">
                      {t.kind === 'service' ? (
                        'Service'
                      ) : (
                        <>
                          Personal
                          <div className="text-2xs text-fg-3">{mine ? 'Yours' : t.user_email || t.user_name || 'Another member'}</div>
                        </>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {t.role ? (
                        <Badge outline>{t.role}</Badge>
                      ) : (
                        <span className="text-xs text-fg-2">{mine ? 'Same as yours' : 'Same as owner'}</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-fg-2 tabular">{formatDate(t.created_at, '')}</td>
                    <td className="px-4 py-2.5 text-xs text-fg-2 tabular">{formatLastUsed(t.last_used_at)}</td>
                    <td className="px-4 py-2.5 text-xs text-fg-2 tabular">{formatDate(t.expires_at, 'Never')}</td>
                    <td className="px-4 py-2.5 text-right">
                      <Button size="sm" variant="ghost" onClick={() => setRevoking(t)}>
                        Revoke
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create API token"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!name.trim() || creating} onClick={create}>
              {creating ? 'Creating…' : 'Create token'}
            </Button>
          </>
        }
      >
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !creating) void create();
          }}
        >
          <Field label="Name" htmlFor="token-name" hint="So you can tell tokens apart later, e.g. where it runs.">
            <Input
              id="token-name"
              autoFocus
              maxLength={80}
              placeholder={kind === 'service' ? 'GitHub Actions deploy' : 'My laptop scripts'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field
            label="Kind"
            hint={
              kind === 'personal'
                ? 'Acts as you, with your role in this workspace. It stops working if you leave.'
                : 'Belongs to the workspace and keeps working when people leave. Use it for CI.'
            }
          >
            <Segmented
              className="self-start"
              label="Token kind"
              value={kind}
              onChange={setKind}
              options={[
                { value: 'personal', label: 'Personal' },
                {
                  value: 'service',
                  label: 'Service',
                  disabled: !isAdmin,
                  title: isAdmin ? undefined : 'Only admins can create service tokens',
                },
              ]}
            />
          </Field>
          {kind === 'service' ? (
            <Field label="Role" htmlFor="token-role" hint="Viewer can only read. Member can change flags. Admin can do everything.">
              <Select id="token-role" value={serviceRole} onChange={(e) => setServiceRole(e.target.value as Role)}>
                <option value="viewer">Viewer</option>
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </Select>
            </Field>
          ) : null}
          <Field label="Expires after" htmlFor="token-expiry">
            <Select id="token-expiry" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
              {EXPIRY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          {!isAdmin ? <p className="text-xs text-fg-3">Only admins can create service tokens.</p> : null}
        </form>
      </Dialog>

      <Dialog
        open={revealed !== null}
        onClose={() => setRevealed(null)}
        title={`Copy "${revealed?.name ?? ''}" now`}
        description="Toggle keeps only a hash of this token, so you won't see it again. Put it in your secret store or CI secrets; anyone who has it can act with its role."
        footer={
          <>
            <Button variant="secondary" onClick={copy}>
              Copy token
            </Button>
            <Button variant="primary" onClick={() => setRevealed(null)}>
              Done
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="break-all rounded-[var(--x-radius)] border border-line bg-surface p-3 font-mono text-xs text-fg">
            {revealed?.secret}
          </div>
          <p className="text-xs text-fg-2">Send it as a bearer token:</p>
          <pre className="overflow-x-auto rounded-[var(--x-radius)] border border-line bg-surface p-3 font-mono text-2xs text-fg-2">
            curl -H &quot;Authorization: Bearer $TOGGLE_TOKEN&quot; {typeof window === 'undefined' ? '' : window.location.origin}/api/v1/whoami
          </pre>
        </div>
      </Dialog>

      <Dialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={`Revoke "${revoking?.name ?? ''}"?`}
        description="Anything still using this token gets 401 straight away. This cannot be undone; you can create a new token instead."
        footer={
          <>
            <Button variant="ghost" onClick={() => setRevoking(null)}>
              Keep token
            </Button>
            <Button variant="danger" disabled={busyRevoke} onClick={revoke}>
              {busyRevoke ? 'Revoking…' : 'Revoke token'}
            </Button>
          </>
        }
      />
    </Card>
  );
}
