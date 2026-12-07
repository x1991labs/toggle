'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, EmptyState, Select, Skeleton, useToast } from '@x1991/ui';
import { apiGet, peekApi } from '@/lib/client-api';
import { absoluteTime, relativeTime } from '@/lib/relative-time';
import { Q } from '@/lib/workspace-queries';
import { useWorkspace } from '../workspace-shell';

interface AuditItem {
  id: string;
  project_id: string | null;
  environment_id: string | null;
  actor_email: string;
  actor_id: string;
  action: string;
  resource_type: string;
  resource_id: string;
  summary: string;
  before_json: unknown;
  after_json: unknown;
  created_at: number;
}

interface AuditPage {
  events: AuditItem[];
  nextBefore?: number | null;
}

interface Member {
  userId: string;
  email: string;
  name: string;
}

const RESOURCE_TYPES: Array<{ value: string; label: string }> = [
  { value: 'flag', label: 'Flags' },
  { value: 'flag_config', label: 'Targeting' },
  { value: 'segment', label: 'Segments' },
  { value: 'environment', label: 'Environments' },
  { value: 'sdk_key', label: 'SDK keys' },
  { value: 'project', label: 'Projects' },
  { value: 'member', label: 'Members' },
  { value: 'api_token', label: 'API tokens' },
  { value: 'integration', label: 'Integrations' },
  { value: 'billing', label: 'Billing' },
];

const PAGE_SIZE = 50;
/** Bookkeeping fields that change on every write and only add noise to a diff. */
const NOISE = new Set(['updated_at', 'updated_by', 'created_at', 'created_by', 'org_id']);

function auditUrl(org: string, filters: { projectId: string; resourceType: string; actorId: string }, before?: number): string {
  const params = new URLSearchParams();
  if (filters.projectId) params.set('projectId', filters.projectId);
  if (filters.resourceType) params.set('resourceType', filters.resourceType);
  if (filters.actorId) params.set('actorId', filters.actorId);
  if (before) {
    params.set('limit', String(PAGE_SIZE));
    params.set('before', String(before));
  }
  const qs = params.toString();
  // The unfiltered first page uses the same URL the sidebar prefetches.
  return qs ? `/api/orgs/${org}/audit?${qs}` : Q.audit(org);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function show(v: unknown): string {
  if (v === undefined) return '—';
  if (typeof v === 'string') return v;
  return JSON.stringify(v, null, 2);
}

/** Top-level fields that differ between before and after (or every field when one side is missing). */
function diffRows(before: unknown, after: unknown): Array<{ field: string; before: unknown; after: unknown }> {
  if (!isRecord(before) && !isRecord(after)) {
    return [{ field: 'value', before: before ?? undefined, after: after ?? undefined }];
  }
  const b = isRecord(before) ? before : {};
  const a = isRecord(after) ? after : {};
  const fields = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((f) => !NOISE.has(f));
  return fields
    .filter((f) => JSON.stringify(b[f]) !== JSON.stringify(a[f]))
    .map((f) => ({ field: f, before: f in b ? b[f] : undefined, after: f in a ? a[f] : undefined }));
}

export default function AuditPage() {
  const { auth, projects } = useWorkspace();
  const toast = useToast();
  const orgSlug = auth.org?.slug;

  const [projectId, setProjectId] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [actorId, setActorId] = useState('');
  const filters = useMemo(() => ({ projectId, resourceType, actorId }), [projectId, resourceType, actorId]);
  const filtered = Boolean(projectId || resourceType || actorId);

  const firstUrl = orgSlug ? auditUrl(orgSlug, filters) : '';
  const cached = firstUrl ? peekApi<AuditPage>(firstUrl) : undefined;
  const [events, setEvents] = useState<AuditItem[]>(() => cached?.events ?? []);
  const [nextBefore, setNextBefore] = useState<number | null>(() => cached?.nextBefore ?? null);
  const [loading, setLoading] = useState(() => !cached);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>(
    () => (orgSlug ? peekApi<{ members: Member[] }>(Q.members(orgSlug))?.members : undefined) ?? [],
  );

  // The server may ignore a filter it does not know yet; never show rows that do not match.
  const keep = useCallback((list: AuditItem[]) => (actorId ? list.filter((e) => e.actor_id === actorId) : list), [actorId]);

  const load = useCallback(async () => {
    if (!orgSlug) return;
    const url = auditUrl(orgSlug, filters);
    const hit = peekApi<AuditPage>(url);
    if (hit) {
      setEvents(keep(hit.events));
      setNextBefore(hit.nextBefore ?? null);
    }
    setLoading(!hit);
    try {
      const res = await apiGet<AuditPage>(url);
      setEvents(keep(res.events));
      setNextBefore(res.nextBefore ?? null);
    } finally {
      setLoading(false);
    }
  }, [orgSlug, filters, keep]);

  useEffect(() => {
    void load().catch((e) => toast(e instanceof Error ? e.message : 'Failed to load audit log', 'bad'));
  }, [load, toast]);

  useEffect(() => {
    if (!orgSlug) return;
    void apiGet<{ members: Member[] }>(Q.members(orgSlug), 30_000)
      .then((res) => setMembers(res.members))
      .catch(() => {});
  }, [orgSlug]);

  const loadMore = async () => {
    if (!orgSlug || !nextBefore) return;
    setLoadingMore(true);
    try {
      const res = await apiGet<AuditPage>(auditUrl(orgSlug, filters, nextBefore));
      setEvents((prev) => {
        const seen = new Set(prev.map((e) => e.id));
        return [...prev, ...keep(res.events).filter((e) => !seen.has(e.id))];
      });
      setNextBefore(res.nextBefore ?? null);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not load older entries', 'bad');
    } finally {
      setLoadingMore(false);
    }
  };

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const actors = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) map.set(m.userId, m.name || m.email);
    for (const e of events) if (!map.has(e.actor_id)) map.set(e.actor_id, e.actor_email || e.actor_id);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [members, events]);
  const actorName = (e: AuditItem) => {
    const m = members.find((x) => x.userId === e.actor_id);
    return m?.name || e.actor_email || e.actor_id;
  };

  const flagHref = (e: AuditItem): string | null => {
    if (e.resource_type !== 'flag' && e.resource_type !== 'flag_config') return null;
    if (e.action === 'flag.archived') return null;
    const project = e.project_id ? projectById.get(e.project_id) : undefined;
    if (!project) return null;
    const flagId = e.resource_id.split(':')[0];
    return `/app/projects/${project.slug}/flags/${flagId}`;
  };

  const clearFilters = () => {
    setProjectId('');
    setResourceType('');
    setActorId('');
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-fg">Audit log</h1>
          <p className="text-sm text-fg-2">Every flag change, targeting edit, SDK key and billing change, with who made it.</p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <Select
            className="w-full sm:w-48"
            aria-label="Filter by project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <Select
            className="w-full sm:w-44"
            aria-label="Filter by kind of change"
            value={resourceType}
            onChange={(e) => setResourceType(e.target.value)}
          >
            <option value="">All changes</option>
            {RESOURCE_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
          <Select className="w-full sm:w-52" aria-label="Filter by person" value={actorId} onChange={(e) => setActorId(e.target.value)}>
            <option value="">Everyone</option>
            {actors.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
          {filtered ? (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="justify-self-start">
              Clear filters
            </Button>
          ) : null}
        </div>
      </div>

      {loading ? (
        <Card className="divide-y divide-line overflow-hidden">
          {['w-72', 'w-64', 'w-80'].map((w) => (
            <div key={w} className="space-y-2 p-4">
              <Skeleton className={`h-5 ${w} max-w-full`} />
              <Skeleton className="h-3 w-40" />
            </div>
          ))}
        </Card>
      ) : events.length === 0 ? (
        filtered ? (
          <EmptyState
            title="No changes match these filters"
            action={
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            }
          >
            Try another project, kind of change or person.
          </EmptyState>
        ) : (
          <EmptyState title="No changes yet">
            When someone creates a flag, edits targeting or changes a key, it shows up here with who did it and what changed.
          </EmptyState>
        )
      ) : (
        <>
          <Card className="divide-y divide-line overflow-hidden">
            {events.map((ev) => {
              const open = expandedId === ev.id;
              const hasChanges = ev.before_json != null || ev.after_json != null;
              const href = flagHref(ev);
              const project = ev.project_id ? projectById.get(ev.project_id) : undefined;
              const rows = open ? diffRows(ev.before_json, ev.after_json) : [];
              return (
                <div key={ev.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium break-words text-fg">{ev.summary}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-fg-3">
                        <span className="text-fg-2">{actorName(ev)}</span>
                        <span aria-hidden="true">·</span>
                        <time dateTime={new Date(ev.created_at).toISOString()} title={absoluteTime(ev.created_at)}>
                          {relativeTime(ev.created_at)}
                        </time>
                        {project && !projectId && projects.length > 1 ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{project.name}</span>
                          </>
                        ) : null}
                        <Badge outline className="ml-0.5 font-mono">
                          {ev.action}
                        </Badge>
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {href ? (
                        <Link
                          href={href}
                          className="rounded-[var(--x-radius-sm)] px-1.5 py-1 text-xs font-medium text-fg-2 hover:bg-hover hover:text-fg"
                        >
                          Open flag
                        </Link>
                      ) : null}
                      {hasChanges ? (
                        <button
                          type="button"
                          onClick={() => setExpandedId(open ? null : ev.id)}
                          aria-expanded={open}
                          className="rounded-[var(--x-radius-sm)] px-1.5 py-1 text-xs font-medium text-fg-2 hover:bg-hover hover:text-fg"
                        >
                          {open ? 'Hide changes' : 'Show changes'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {open ? (
                    <div className="mt-3 overflow-hidden rounded-[var(--x-radius)] border border-code-line bg-code-bg">
                      {rows.length === 0 ? (
                        <p className="px-3 py-2 text-xs text-code-muted">No field changed apart from timestamps.</p>
                      ) : (
                        <div className="divide-y divide-code-line">
                          <div className="hidden grid-cols-[minmax(0,10rem)_1fr_1fr] gap-3 px-3 py-1.5 text-2xs text-code-muted sm:grid">
                            <span>Field</span>
                            <span>Before</span>
                            <span>After</span>
                          </div>
                          {rows.map((r) => (
                            <div key={r.field} className="grid grid-cols-1 gap-1 px-3 py-2 sm:grid-cols-[minmax(0,10rem)_1fr_1fr] sm:gap-3">
                              <span className="font-mono text-2xs break-all text-code-key">{r.field}</span>
                              <pre className="max-h-48 overflow-auto font-mono text-2xs whitespace-pre-wrap break-all text-code-muted">
                                <span className="mr-1 text-code-muted sm:sr-only">before</span>
                                {show(r.before)}
                              </pre>
                              <pre className="max-h-48 overflow-auto font-mono text-2xs whitespace-pre-wrap break-all text-code-fg">
                                <span className="mr-1 text-code-muted sm:sr-only">after</span>
                                {show(r.after)}
                              </pre>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </Card>
          {nextBefore ? (
            <div className="flex justify-center">
              <Button variant="secondary" disabled={loadingMore} onClick={loadMore}>
                {loadingMore ? 'Loading…' : 'Show older changes'}
              </Button>
            </div>
          ) : (
            <p className="text-center text-xs text-fg-3">No older changes.</p>
          )}
        </>
      )}
    </div>
  );
}
