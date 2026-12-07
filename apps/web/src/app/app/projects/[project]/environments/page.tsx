'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Check, ClipboardCheck, Copy } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CodeBlock,
  Dialog,
  Field,
  Input,
  Segmented,
  Select,
  Skeleton,
  Switch,
  useToast,
} from '@x1991/ui';
import { apiFetch, apiGet, peekApi } from '@/lib/client-api';
import { absoluteTime, relativeTime } from '@/lib/relative-time';
import { pickEnv, Q } from '@/lib/workspace-queries';
import { AgentSetupCard } from '@/components/agent-setup-card';
import { useWorkspace } from '../../../workspace-shell';

interface EnvironmentItem {
  id: string;
  key: string;
  name: string;
  is_protected: boolean;
  /** "Changes need a review" is switched on (stored setting). */
  requires_review?: boolean;
  /** The setting applies now: on, and the plan includes change approvals. */
  reviewEnforced?: boolean;
  ruleset_version: number;
  signing_public_key?: string | null;
}

interface SdkKeyItem {
  id: string;
  kind: 'server' | 'client';
  label: string;
  key_prefix: string;
  last_used_at: number | null;
  revoked_at: number | null;
  created_at: number;
}

/** Mirrors the server: production and protected environments need their key typed to delete. */
const needsTypedConfirm = (env: EnvironmentItem) => env.key === 'production' || env.is_protected;

export default function EnvironmentsPage() {
  const params = useParams<{ project: string }>();
  const { auth } = useWorkspace();
  const toast = useToast();

  const orgSlug = auth.org?.slug;
  const cachedEnvs = orgSlug
    ? peekApi<{ environments: EnvironmentItem[] }>(Q.envs(orgSlug, params.project))
    : undefined;
  const initialEnv = pickEnv(cachedEnvs?.environments, 'development');
  const cachedKeys = orgSlug ? peekApi<{ keys: SdkKeyItem[] }>(Q.keys(orgSlug, params.project, initialEnv)) : undefined;

  const [environments, setEnvironments] = useState<EnvironmentItem[]>(() => cachedEnvs?.environments ?? []);
  const [selectedEnvKey, setSelectedEnvKey] = useState(initialEnv);
  const [keys, setKeys] = useState<SdkKeyItem[]>(() => cachedKeys?.keys ?? []);

  const [newEnvOpen, setNewEnvOpen] = useState(false);
  const [envName, setEnvName] = useState('');
  const [envKey, setEnvKey] = useState('');

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const [newKeyOpen, setNewKeyOpen] = useState(false);
  const [keyLabel, setKeyLabel] = useState('');
  const [keyKind, setKeyKind] = useState<'server' | 'client'>('server');
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<SdkKeyItem | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const [snippetTab, setSnippetTab] = useState<'ts' | 'react' | 'openfeature' | 'curl'>('ts');

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://toggle.x1991labs.com';

  const load = useCallback(async () => {
    if (!orgSlug) return;
    const keysUrl = Q.keys(orgSlug, params.project, selectedEnvKey);
    const cached = peekApi<{ keys: SdkKeyItem[] }>(keysUrl);
    if (cached) setKeys(cached.keys);
    const [envsRes, keysRes] = await Promise.all([
      apiGet<{ environments: EnvironmentItem[] }>(Q.envs(orgSlug, params.project)),
      apiGet<{ keys: SdkKeyItem[] }>(keysUrl).catch(() => null),
    ]);
    setEnvironments(envsRes.environments);
    const active = pickEnv(envsRes.environments, selectedEnvKey);
    if (active !== selectedEnvKey) {
      setSelectedEnvKey(active);
      return;
    }
    if (!keysRes) throw new Error('Failed to load SDK keys');
    setKeys(keysRes.keys);
  }, [orgSlug, params.project, selectedEnvKey]);

  useEffect(() => {
    void load().catch((e) => toast(e instanceof Error ? e.message : 'Failed to load environments', 'bad'));
  }, [load, toast]);

  const activeEnv = environments.find((e) => e.key === selectedEnvKey);
  const isAdmin = auth.role === 'admin';
  const envUrl = (key: string) => `/api/orgs/${orgSlug}/projects/${params.project}/environments/${key}`;

  const handleToggleProtected = async (next: boolean) => {
    if (!orgSlug || !activeEnv) return;
    try {
      await apiFetch(envUrl(activeEnv.key), {
        method: 'PATCH',
        body: JSON.stringify({ isProtected: next }),
      });
      toast(`${activeEnv.name} protection ${next ? 'enabled' : 'disabled'}`);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update protection', 'bad');
    }
  };

  const hasApprovals = auth.org?.plan.id === 'team';

  const handleToggleReview = async (next: boolean) => {
    if (!orgSlug || !activeEnv) return;
    setBusy('review');
    try {
      await apiFetch(envUrl(activeEnv.key), {
        method: 'PATCH',
        body: JSON.stringify({ requiresReview: next }),
      });
      toast(
        next
          ? `Changes in ${activeEnv.name} now need a review`
          : `Changes in ${activeEnv.name} no longer need a review`,
      );
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not change the review setting', 'bad');
    } finally {
      setBusy(null);
    }
  };

  const handleCreateEnv = async () => {
    if (!orgSlug) return;
    try {
      const key = envKey.trim().toLowerCase();
      await apiFetch(`/api/orgs/${orgSlug}/projects/${params.project}/environments`, {
        method: 'POST',
        body: JSON.stringify({ key, name: envName.trim() }),
      });
      setNewEnvOpen(false);
      setEnvName('');
      setEnvKey('');
      toast('Environment created');
      setSelectedEnvKey(key);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create environment', 'bad');
    }
  };

  const handleRename = async () => {
    if (!orgSlug || !activeEnv || !renameValue.trim()) return;
    setBusy('rename');
    try {
      await apiFetch(envUrl(activeEnv.key), { method: 'PATCH', body: JSON.stringify({ name: renameValue.trim() }) });
      setRenameOpen(false);
      toast('Environment renamed');
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not rename the environment', 'bad');
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    if (!orgSlug || !activeEnv) return;
    setBusy('delete');
    try {
      await apiFetch(envUrl(activeEnv.key), {
        method: 'DELETE',
        body: JSON.stringify({ confirm: deleteConfirm.trim() }),
      });
      setDeleteOpen(false);
      setDeleteConfirm('');
      toast(`Deleted ${activeEnv.name}`);
      const next = environments.find((e) => e.id !== activeEnv.id);
      if (next) setSelectedEnvKey(next.key);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not delete the environment', 'bad');
    } finally {
      setBusy(null);
    }
  };

  const handleCreateKey = async () => {
    if (!orgSlug || !activeEnv) return;
    try {
      const res = await apiFetch<{ secret: string }>(`${envUrl(activeEnv.key)}/keys`, {
        method: 'POST',
        body: JSON.stringify({ kind: keyKind, label: keyLabel.trim() }),
      });
      setNewKeyOpen(false);
      setKeyLabel('');
      setRevealedSecret(res.secret);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create SDK key', 'bad');
    }
  };

  const handleRevokeKey = async (key: SdkKeyItem) => {
    if (!orgSlug || !activeEnv) return;
    setBusy(`revoke:${key.id}`);
    try {
      await apiFetch(`${envUrl(activeEnv.key)}/keys/${key.id}`, { method: 'DELETE' });
      setRevokeTarget(null);
      toast(`Revoked "${key.label}"`);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to revoke key', 'bad');
    } finally {
      setBusy(null);
    }
  };

  const copyPublicKey = () => {
    if (!activeEnv?.signing_public_key) return;
    void navigator.clipboard.writeText(activeEnv.signing_public_key);
    setCopiedKey(true);
    window.setTimeout(() => setCopiedKey(false), 1500);
  };

  const snippetSample =
    snippetTab === 'ts'
      ? `import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({
  sdkKey: process.env.TOGGLE_SDK_KEY!,
  baseUrl: '${origin}',
});

await toggle.ready();
const enabled = toggle.bool('new-onboarding', false, { key: 'user_123' });`
      : snippetTab === 'react'
        ? `import { createToggleClient } from '@x1991/toggle-sdk';
import { ToggleProvider, useFlag } from '@x1991/toggle-sdk/react';

const client = createToggleClient({
  sdkKey: process.env.NEXT_PUBLIC_TOGGLE_KEY!,
  baseUrl: '${origin}',
});`
        : snippetTab === 'openfeature'
          ? `import { OpenFeature } from '@openfeature/server-sdk';
import { createToggleClient } from '@x1991/toggle-sdk';
import { ToggleOpenFeatureProvider } from '@x1991/toggle-sdk/openfeature';

const client = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY!, baseUrl: '${origin}' });
await OpenFeature.setProviderAndWait(new ToggleOpenFeatureProvider(client));`
          : `curl -X POST ${origin}/api/v1/sdk/evaluate \\
  -H "Authorization: Bearer YOUR_SDK_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"flagKey":"new-onboarding","defaultValue":false,"context":{"key":"user_123"}}'`;

  const activeKeys = keys.filter((k) => !k.revoked_at);
  const lastEnv = environments.length <= 1;
  const typedOk = !activeEnv || !needsTypedConfirm(activeEnv) || deleteConfirm.trim() === activeEnv.key;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-fg">Environments &amp; keys</h1>
          <p className="text-sm text-fg-2">Each environment has its own flag settings and SDK keys.</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {environments.length > 0 ? (
            <>
              <div className="hidden max-w-full overflow-x-auto sm:block">
                <Segmented
                  label="Environment"
                  value={selectedEnvKey}
                  onChange={setSelectedEnvKey}
                  options={environments.map((e) => ({
                    value: e.key,
                    title: e.requires_review ? `Changes in ${e.name} need a review` : undefined,
                    label: e.requires_review ? (
                      <span className="inline-flex items-center gap-1">
                        {e.name}
                        <ClipboardCheck className="h-3 w-3 text-fg-3" aria-label="needs a review" />
                      </span>
                    ) : (
                      e.name
                    ),
                  }))}
                />
              </div>
              <div className="w-44 sm:hidden">
              <Select
                aria-label="Environment"
                value={selectedEnvKey}
                onChange={(e) => setSelectedEnvKey(e.target.value)}
              >
                {environments.map((e) => (
                  <option key={e.id} value={e.key}>
                    {e.requires_review ? `${e.name} (needs review)` : e.name}
                  </option>
                ))}
              </Select>
              </div>
            </>
          ) : null}
          {isAdmin ? (
            <Button variant="secondary" onClick={() => setNewEnvOpen(true)}>
              New environment
            </Button>
          ) : null}
        </div>
      </div>

      {environments.length === 0 ? (
        <Card className="p-5">
          <Skeleton className="h-20 w-full" />
        </Card>
      ) : activeEnv ? (
        <Card className="divide-y divide-line">
          <div className="flex flex-wrap items-start justify-between gap-4 p-5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-md font-medium text-fg">{activeEnv.name}</h2>
                <Badge outline className="font-mono">
                  {activeEnv.key}
                </Badge>
                <Badge outline className="font-mono">
                  ruleset v{activeEnv.ruleset_version}
                </Badge>
                {activeEnv.requires_review ? (
                  activeEnv.reviewEnforced ? (
                    <Badge>
                      <ClipboardCheck className="h-3 w-3" aria-hidden="true" />
                      Needs review
                    </Badge>
                  ) : (
                    <Badge tone="warn">Review not enforced</Badge>
                  )
                ) : null}
              </div>
              <p className="mt-1 text-xs text-fg-2">
                Protected environments restrict flag toggles and rule edits to workspace admins (Pro/Team).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs">
                <span>Protected</span>
                <Switch
                  checked={activeEnv.is_protected}
                  disabled={!isAdmin}
                  onCheckedChange={handleToggleProtected}
                  label="Protect environment"
                />
              </label>
              {isAdmin ? (
                <div className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRenameValue(activeEnv.name);
                      setRenameOpen(true);
                    }}
                  >
                    Rename
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-bad hover:text-bad"
                    disabled={lastEnv}
                    title={lastEnv ? 'A project needs at least one environment' : undefined}
                    onClick={() => {
                      setDeleteConfirm('');
                      setDeleteOpen(true);
                    }}
                  >
                    Delete
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5 py-4">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-medium text-fg" id="review-setting-label">
                Changes need a review
              </p>
              <p className="mt-0.5 max-w-prose text-xs leading-relaxed text-fg-2">
                Targeting changes in {activeEnv.name} wait until someone other than the author approves them.{' '}
                {activeEnv.is_protected
                  ? 'Admins can still turn a flag off right away.'
                  : 'Anyone can still turn a flag off right away.'}
              </p>
              {activeEnv.requires_review && !activeEnv.reviewEnforced ? (
                <p role="note" className="mt-2 max-w-prose rounded-[var(--x-radius)] border border-warn/40 bg-warn-soft px-2.5 py-1.5 text-xs text-fg">
                  Not enforced right now: your plan doesn’t include change approvals, so changes in {activeEnv.name} go
                  live without a review.{' '}
                  <Link href="/app/settings" className="underline underline-offset-2">
                    Move to Team
                  </Link>{' '}
                  to enforce it again.
                </p>
              ) : !hasApprovals ? (
                <p className="mt-1 text-xs text-fg-3">
                  Part of the Team plan.{' '}
                  {isAdmin ? (
                    <Link href="/app/settings" className="text-fg underline underline-offset-2">
                      Upgrade to Team
                    </Link>
                  ) : (
                    'Ask an admin to upgrade to Team'
                  )}{' '}
                  to require reviews.
                </p>
              ) : !isAdmin ? (
                <p className="mt-1 text-xs text-fg-3">Only admins can change this.</p>
              ) : activeEnv.requires_review ? (
                <p className="mt-1 text-xs text-fg-3">
                  Requests show up in{' '}
                  <Link href="/app/reviews" className="text-fg underline underline-offset-2">
                    Reviews
                  </Link>
                  .
                </p>
              ) : null}
            </div>
            <Switch
              checked={Boolean(activeEnv.requires_review)}
              // Turning it off stays possible after a downgrade, so the stored setting can be cleared.
              disabled={!isAdmin || busy === 'review' || (!hasApprovals && !activeEnv.requires_review)}
              onCheckedChange={(next) => void handleToggleReview(next)}
              label={`Changes in ${activeEnv.name} need a review`}
            />
          </div>
          {activeEnv.signing_public_key ? (
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-fg">Signing public key</p>
                <p className="mt-0.5 text-xs text-fg-2">SDKs can verify rules with this key.</p>
                <code className="mt-1.5 block truncate font-mono text-xs text-fg-2" title={activeEnv.signing_public_key}>
                  {activeEnv.signing_public_key}
                </code>
              </div>
              <Button size="sm" variant="secondary" onClick={copyPublicKey} aria-label="Copy signing public key">
                {copiedKey ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                {copiedKey ? 'Copied' : 'Copy'}
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-fg">
              SDK keys{activeEnv ? ` · ${activeEnv.name}` : ''}
              {keys.length > 0 ? <span className="ml-1.5 text-xs font-normal text-fg-3">{activeKeys.length} active</span> : null}
            </h2>
            <p className="mt-0.5 max-w-prose text-xs text-fg-2">
              Server keys (<code className="font-mono text-fg">tgl_srv_</code>) receive every flag. Client keys (
              <code className="font-mono text-fg">tgl_cli_</code>) receive only flags marked available to client SDKs.
            </p>
          </div>
          {isAdmin ? (
            <Button variant="secondary" size="sm" onClick={() => setNewKeyOpen(true)}>
              Create SDK key
            </Button>
          ) : null}
        </div>
        {keys.length === 0 ? (
          <p className="px-4 py-4 text-sm text-fg-2">
            No keys for this environment yet.{isAdmin ? ' Create one to connect an app.' : ' Ask an admin to create one.'}
          </p>
        ) : null}
        <ul className="divide-y divide-line sm:hidden">
          {keys.map((k) => (
            <li key={k.id} className="flex items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-fg">{k.label}</div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-2">
                  <Badge outline className="font-mono">
                    {k.kind}
                  </Badge>
                  <span className="font-mono">{k.key_prefix}…</span>
                  <Badge tone={k.revoked_at ? 'bad' : 'ok'}>{k.revoked_at ? 'Revoked' : 'Active'}</Badge>
                </div>
                <p className="mt-1 text-2xs text-fg-3">
                  Created {relativeTime(k.created_at)} · {k.last_used_at ? `last used ${relativeTime(k.last_used_at)}` : 'never used'}
                </p>
              </div>
              {isAdmin && !k.revoked_at ? (
                <Button size="sm" variant="ghost" onClick={() => setRevokeTarget(k)}>
                  Revoke
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {keys.length > 0 ? (
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-surface text-2xs font-medium text-fg-3">
                  <th className="px-4 py-2">Label</th>
                  <th className="px-4 py-2">Kind</th>
                  <th className="px-4 py-2">Prefix</th>
                  <th className="px-4 py-2">Created</th>
                  <th className="px-4 py-2">Last used</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id} className="border-b border-line last:border-b-0">
                    <td className="px-4 py-2.5 font-medium text-fg">{k.label}</td>
                    <td className="px-4 py-2.5">
                      <Badge outline className="font-mono">
                        {k.kind}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-fg-2">{k.key_prefix}…</td>
                    <td className="px-4 py-2.5 text-xs whitespace-nowrap text-fg-2" title={absoluteTime(k.created_at)}>
                      {relativeTime(k.created_at)}
                    </td>
                    <td
                      className="px-4 py-2.5 text-xs whitespace-nowrap text-fg-2"
                      title={k.last_used_at ? absoluteTime(k.last_used_at) : undefined}
                    >
                      {k.last_used_at ? relativeTime(k.last_used_at) : <span className="text-fg-3">Never</span>}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge tone={k.revoked_at ? 'bad' : 'ok'}>{k.revoked_at ? 'Revoked' : 'Active'}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {isAdmin && !k.revoked_at ? (
                        <Button size="sm" variant="ghost" onClick={() => setRevokeTarget(k)}>
                          Revoke
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>

      <AgentSetupCard compact projectSlug={params.project} envKey={activeEnv?.key} />

      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium text-fg">Connect your application</h2>
          <Segmented
            size="sm"
            label="SDK snippet"
            value={snippetTab}
            onChange={setSnippetTab}
            options={[
              { value: 'ts', label: 'TypeScript' },
              { value: 'react', label: 'React' },
              { value: 'openfeature', label: 'OpenFeature' },
              { value: 'curl', label: 'cURL' },
            ]}
          />
        </div>
        <CodeBlock code={snippetSample} />
      </Card>

      <Dialog
        open={newEnvOpen}
        onClose={() => setNewEnvOpen(false)}
        title="Create environment"
        description="Every flag gets a setting here, off to start with. You can then create SDK keys for it."
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewEnvOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!envName.trim() || !envKey.trim()} onClick={handleCreateEnv}>
              Create environment
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Name" htmlFor="env-name">
            <Input
              id="env-name"
              placeholder="Staging"
              value={envName}
              onChange={(e) => {
                setEnvName(e.target.value);
                if (!envKey) setEnvKey(e.target.value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-'));
              }}
            />
          </Field>
          <Field label="Key" htmlFor="env-key" hint="Used in API paths and SDK setups. It cannot be changed later.">
            <Input id="env-key" className="font-mono" value={envKey} onChange={(e) => setEnvKey(e.target.value)} />
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="Rename environment"
        description={activeEnv ? <>The key stays <code className="font-mono text-fg">{activeEnv.key}</code>, so SDK keys and API paths keep working.</> : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!renameValue.trim() || busy === 'rename'} onClick={handleRename}>
              {busy === 'rename' ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRename();
          }}
        >
          <Field label="Name" htmlFor="env-rename">
            <Input id="env-rename" maxLength={80} value={renameValue} onChange={(e) => setRenameValue(e.target.value)} />
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={activeEnv ? `Delete ${activeEnv.name}?` : 'Delete environment?'}
        description="This cannot be undone."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={!typedOk || busy === 'delete'} onClick={handleDelete}>
              {busy === 'delete' ? 'Deleting…' : 'Delete environment'}
            </Button>
          </>
        }
      >
        {activeEnv ? (
          <div className="space-y-3 text-sm text-fg-2">
            <p>Deleting it also removes:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                its {activeKeys.length} active SDK key{activeKeys.length === 1 ? '' : 's'}, so requests made with them are refused
              </li>
              <li>every flag&rsquo;s settings and targeting rules in this environment</li>
              <li>its segments and published rulesets</li>
            </ul>
            {needsTypedConfirm(activeEnv) ? (
              <Field
                label={
                  <>
                    Type <code className="font-mono">{activeEnv.key}</code> to confirm
                  </>
                }
                htmlFor="env-delete-confirm"
              >
                <Input
                  id="env-delete-confirm"
                  className="font-mono"
                  autoComplete="off"
                  spellCheck={false}
                  value={deleteConfirm}
                  onChange={(e) => setDeleteConfirm(e.target.value)}
                />
              </Field>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={newKeyOpen}
        onClose={() => setNewKeyOpen(false)}
        title="Create SDK key"
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewKeyOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!keyLabel.trim()} onClick={handleCreateKey}>
              Create key
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Label" htmlFor="key-label">
            <Input
              id="key-label"
              placeholder="e.g. Production API worker"
              value={keyLabel}
              onChange={(e) => setKeyLabel(e.target.value)}
            />
          </Field>
          <Field label="Key kind" htmlFor="key-kind">
            <Select id="key-kind" value={keyKind} onChange={(e) => setKeyKind(e.target.value as 'server' | 'client')}>
              <option value="server">Server key (tgl_srv_...) — full ruleset</option>
              <option value="client">Client key (tgl_cli_...) — client-side flags only</option>
            </Select>
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        title={revokeTarget ? `Revoke "${revokeTarget.label}"?` : 'Revoke key?'}
        description="Requests made with this key are refused from now on. This cannot be undone; create a new key to replace it."
        footer={
          <>
            <Button variant="ghost" onClick={() => setRevokeTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={!revokeTarget || busy === `revoke:${revokeTarget.id}`}
              onClick={() => revokeTarget && handleRevokeKey(revokeTarget)}
            >
              Revoke key
            </Button>
          </>
        }
      />

      <Dialog
        open={revealedSecret !== null}
        onClose={() => setRevealedSecret(null)}
        title="Copy your new SDK key"
        description="This secret is stored as a SHA-256 hash and will not be shown again."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                if (revealedSecret) {
                  void navigator.clipboard.writeText(revealedSecret);
                  toast('Copied SDK key to clipboard');
                }
              }}
            >
              Copy secret
            </Button>
            <Button variant="primary" onClick={() => setRevealedSecret(null)}>
              Done
            </Button>
          </>
        }
      >
        <div className="rounded-[var(--x-radius)] border border-line bg-surface p-3 font-mono text-xs break-all text-fg">
          {revealedSecret}
        </div>
      </Dialog>
    </div>
  );
}
