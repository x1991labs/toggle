'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  Input,
  Segmented,
  useToast,
} from '@x1991/ui';
import { apiFetch, apiGet, peekApi } from '@/lib/client-api';
import { pickEnv, Q } from '@/lib/workspace-queries';
import { useWorkspace } from '../../../workspace-shell';

interface EnvironmentItem {
  id: string;
  key: string;
  name: string;
}

interface SegmentItem {
  id: string;
  key: string;
  name: string;
  description: string;
  included_keys: string[];
  excluded_keys: string[];
  rules: Array<{ id: string; clauses: Array<{ attribute: string; operator: string; values: unknown[] }> }>;
  version: number;
}

export default function SegmentsPage() {
  const params = useParams<{ project: string }>();
  const { auth } = useWorkspace();
  const toast = useToast();

  const orgSlug = auth.org?.slug;
  const cachedEnvs = orgSlug
    ? peekApi<{ environments: EnvironmentItem[] }>(Q.envs(orgSlug, params.project))
    : undefined;
  const initialEnv = pickEnv(cachedEnvs?.environments, 'development');
  const cachedSegments = orgSlug
    ? peekApi<{ segments: SegmentItem[] }>(Q.segments(orgSlug, params.project, initialEnv))
    : undefined;

  const [environments, setEnvironments] = useState<EnvironmentItem[]>(() => cachedEnvs?.environments ?? []);
  const [envKey, setEnvKey] = useState(initialEnv);
  const [segments, setSegments] = useState<SegmentItem[]>(() => cachedSegments?.segments ?? []);
  const [createOpen, setCreateOpen] = useState(false);

  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [included, setIncluded] = useState('');
  const [excluded, setExcluded] = useState('');
  const [emailSuffix, setEmailSuffix] = useState('');

  // Links from the flag page ("Create it in Production") pass ?env= so the right environment opens.
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('env');
    if (requested) setEnvKey(requested);
  }, []);

  const load = useCallback(async () => {
    if (!orgSlug) return;
    const segUrl = Q.segments(orgSlug, params.project, envKey);
    const cached = peekApi<{ segments: SegmentItem[] }>(segUrl);
    if (cached) setSegments(cached.segments);
    const [envsRes, segRes] = await Promise.all([
      apiGet<{ environments: EnvironmentItem[] }>(Q.envs(orgSlug, params.project)),
      apiGet<{ segments: SegmentItem[] }>(segUrl).catch(() => null),
    ]);
    setEnvironments(envsRes.environments);
    const active = pickEnv(envsRes.environments, envKey);
    if (active !== envKey) {
      setEnvKey(active);
      return;
    }
    if (!segRes) throw new Error('Failed to load segments');
    setSegments(segRes.segments);
  }, [orgSlug, params.project, envKey]);

  useEffect(() => {
    void load().catch((e) => toast(e instanceof Error ? e.message : 'Failed to load segments', 'bad'));
  }, [load, toast]);

  const handleCreate = async () => {
    if (!orgSlug) return;
    try {
      const rules = emailSuffix.trim()
        ? [
            {
              id: 'seg-email-rule',
              clauses: [{ attribute: 'email', operator: 'ends_with', values: [emailSuffix.trim()] }],
            },
          ]
        : [];

      await apiFetch(`/api/orgs/${orgSlug}/projects/${params.project}/environments/${envKey}/segments`, {
        method: 'POST',
        body: JSON.stringify({
          key: key.trim().toLowerCase(),
          name: name.trim(),
          description: desc.trim(),
          includedKeys: included
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          excludedKeys: excluded
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          rules,
        }),
      });
      setCreateOpen(false);
      setKey('');
      setName('');
      setDesc('');
      setIncluded('');
      setExcluded('');
      setEmailSuffix('');
      toast('Segment created and ruleset published');
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create segment', 'bad');
    }
  };

  const handleDelete = async (segKey: string) => {
    if (!orgSlug) return;
    try {
      await apiFetch(`/api/orgs/${orgSlug}/projects/${params.project}/environments/${envKey}/segments/${segKey}`, {
        method: 'DELETE',
      });
      toast(`Deleted segment "${segKey}"`);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete segment', 'bad');
    }
  };

  const canWrite = auth.role === 'admin' || auth.role === 'member';

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-fg">Segments</h1>
          <p className="text-sm text-fg-2">Groups of users or accounts you can target from any flag.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {environments.length > 0 ? (
            <Segmented
              label="Environment"
              value={envKey}
              onChange={setEnvKey}
              options={environments.map((e) => ({ value: e.key, label: e.name }))}
            />
          ) : null}
          {canWrite && segments.length > 0 ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              New segment
            </Button>
          ) : null}
        </div>
      </div>

      {segments.length === 0 ? (
        <EmptyState
          title="No segments in this environment"
          action={
            canWrite ? (
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                Create segment
              </Button>
            ) : null
          }
        >
          Define beta testers, internal staff or enterprise accounts once, then target them from any flag.
        </EmptyState>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {segments.map((seg) => (
            <Card key={seg.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-mono text-sm font-medium text-fg">{seg.key}</h2>
                    <Badge outline>v{seg.version}</Badge>
                  </div>
                  <p className="text-xs text-fg-2">{seg.name}</p>
                </div>
                {canWrite ? (
                  <Button size="sm" variant="ghost" onClick={() => handleDelete(seg.key)}>
                    Delete
                  </Button>
                ) : null}
              </div>
              <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-3 text-xs">
                {[
                  ['Included', seg.included_keys.length],
                  ['Excluded', seg.excluded_keys.length],
                  ['Rules', seg.rules.length],
                ].map(([label, count]) => (
                  <div key={label}>
                    <dt className="text-fg-3">{label}</dt>
                    <dd className="text-sm font-medium text-fg tabular">{count}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          ))}
        </div>
      )}

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create segment"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!key.trim() || !name.trim()} onClick={handleCreate}>
              Create segment
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Name" htmlFor="seg-name">
            <Input
              id="seg-name"
              placeholder="Beta testers"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!key) {
                  setKey(
                    e.target.value
                      .toLowerCase()
                      .replace(/[^a-z0-9._-]+/g, '-')
                      .replace(/^-+|-+$/g, ''),
                  );
                }
              }}
            />
          </Field>
          <Field label="Key" htmlFor="seg-key">
            <Input id="seg-key" className="font-mono" value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <Field label="Included context keys (comma-separated)" htmlFor="seg-inc">
            <Input
              id="seg-inc"
              className="font-mono"
              placeholder="usr_1, usr_2"
              value={included}
              onChange={(e) => setIncluded(e.target.value)}
            />
          </Field>
          <Field label="Excluded context keys (comma-separated)" htmlFor="seg-exc">
            <Input
              id="seg-exc"
              className="font-mono"
              placeholder="usr_blocked"
              value={excluded}
              onChange={(e) => setExcluded(e.target.value)}
            />
          </Field>
          <Field label="Optional email domain rule (e.g. @x1991labs.com)" htmlFor="seg-email">
            <Input
              id="seg-email"
              className="font-mono"
              placeholder="@company.com"
              value={emailSuffix}
              onChange={(e) => setEmailSuffix(e.target.value)}
            />
          </Field>
        </div>
      </Dialog>
    </div>
  );
}
