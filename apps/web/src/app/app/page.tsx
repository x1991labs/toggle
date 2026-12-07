'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Copy, ShieldAlert } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  Input,
  Kbd,
  Segmented,
  Select,
  Skeleton,
  StatusDot,
  Switch,
  useHotkeys,
  useToast,
} from '@x1991/ui';
import type { FlagValueType, ServeSpec, TargetingRule } from '@x1991/toggle-engine';
import { apiFetch, apiGet, peekApi } from '@/lib/client-api';
import { pickEnv, prefetchPage, Q } from '@/lib/workspace-queries';
import { AgentSetupCard } from '@/components/agent-setup-card';
import { useWorkspace } from './workspace-shell';

interface EnvironmentItem {
  id: string;
  key: string;
  name: string;
  is_protected: boolean;
  ruleset_version: number;
}

interface FlagListItem {
  id: string;
  key: string;
  name: string;
  description: string;
  value_type: FlagValueType;
  client_side_available: boolean;
  tags: string[];
  temporary?: boolean;
  config: {
    enabled: boolean;
    default_serve: ServeSpec;
    rules: TargetingRule[];
    version: number;
    updated_at: number;
  } | null;
}

interface FlagListResponse {
  flags: FlagListItem[];
  /** Older cached responses and older servers have neither field. */
  nextCursor?: string | null;
  total?: number;
}

interface StaleFlag {
  key: string;
  name: string;
  valueType: FlagValueType;
  temporary: boolean;
  serving: { variation: string; value: unknown; name?: string } | null;
  unchangedDays: number;
  reasons: string[];
  evaluations: { total: number; byVariation: Record<string, number> } | null;
}

interface StaleResponse {
  days: number;
  telemetry: boolean;
  flags: StaleFlag[];
}

type BulkAction = 'enable' | 'disable' | 'archive' | 'restore';

interface BulkResponse {
  results: Array<{ key: string; status: 'updated' | 'unchanged' | 'not_found' | 'quota_exceeded' | 'review_required'; message?: string }>;
  updated: number;
}

type ViewFilter = 'all' | 'on' | 'off' | 'cleanup';

/** Rows rendered at once; more appear with "Show more" so 500 flags never land in the DOM at once. */
const RENDER_STEP = 100;
const SERVER_PAGE = 200;

/** Evaluations per flag from SDK telemetry, for the list's usage column. One request per environment. */
interface ProjectUsageResponse {
  flags: Record<string, { last7: number; sparkline: number[] }>;
}
const projectUsageUrl = (org: string, project: string, env: string) =>
  `/api/orgs/${org}/projects/${project}/usage?env=${encodeURIComponent(env)}&days=7`;
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const fullNumber = new Intl.NumberFormat('en-US');

/** Seven tiny daily bars, oldest first. Decorative: the number beside it carries the meaning. */
function Sparkline({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  const h = 14;
  return (
    <svg width={values.length * 4 - 1} height={h} aria-hidden="true" className="shrink-0">
      {values.map((v, i) => {
        const barHeight = v > 0 ? Math.max(2, (v / max) * h) : 1;
        return (
          <rect
            key={i}
            x={i * 4}
            y={h - barHeight}
            width={3}
            height={barHeight}
            fill={v > 0 ? 'color-mix(in srgb, var(--x-fg) 55%, transparent)' : 'var(--x-line-strong)'}
          />
        );
      })}
    </svg>
  );
}

function summarizeServe(serve: ServeSpec | undefined): string {
  if (!serve) return '—';
  if (serve.kind === 'variation') return `serve ${serve.variation}`;
  return serve.weights.map((w) => `${w.variation} ${Math.round(w.weight / 1000)}%`).join(' / ');
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function formatValue(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value ?? null);
}

/** The prompt a developer pastes into their coding agent to take a finished flag out of the code. */
function removalPrompt(flag: Pick<StaleFlag, 'key' | 'serving'>): string {
  if (flag.serving) {
    const value = formatValue(flag.serving.value);
    return `Remove the Toggle flag \`${flag.key}\` from this codebase: it serves \`${value}\` to everyone. Find every usage (grep for '${flag.key}'), keep the \`${value}\` branch, delete the other, remove now-unused imports and tests, then tell me so I can archive it.`;
  }
  return `Find every usage of the Toggle flag \`${flag.key}\` in this codebase (grep for '${flag.key}'). List each place it is read and what each value does, so I can decide which branch to keep before removing it.`;
}

function Checkbox({
  checked,
  indeterminate,
  onChange,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      aria-label={label}
      className="h-[14px] w-[14px] shrink-0 cursor-pointer accent-fg"
    />
  );
}

export default function WorkspaceFlagsPage() {
  const { auth, activeProject } = useWorkspace();
  const toast = useToast();
  const router = useRouter();
  const searchRef = useRef<HTMLInputElement>(null);

  const orgSlug = auth.org?.slug;
  const projectSlug = activeProject?.slug;

  // Start from whatever the cache already holds so revisiting this page is instant.
  // The default list uses Q.flags, the same URL the sidebar prefetch warms.
  const cachedEnvs =
    orgSlug && projectSlug ? peekApi<{ environments: EnvironmentItem[] }>(Q.envs(orgSlug, projectSlug)) : undefined;
  const initialEnv = pickEnv(cachedEnvs?.environments, 'development');
  const cachedFlags =
    orgSlug && projectSlug ? peekApi<FlagListResponse>(Q.flags(orgSlug, projectSlug, initialEnv)) : undefined;

  const [environments, setEnvironments] = useState<EnvironmentItem[]>(() => cachedEnvs?.environments ?? []);
  const [envKey, setEnvKey] = useState<string>(initialEnv);
  const [flags, setFlags] = useState<FlagListItem[]>(() => cachedFlags?.flags ?? []);
  const [nextCursor, setNextCursor] = useState<string | null>(() => cachedFlags?.nextCursor ?? null);
  const [total, setTotal] = useState<number>(() => cachedFlags?.total ?? cachedFlags?.flags.length ?? 0);
  const [loading, setLoading] = useState(() => !cachedFlags);
  const [loadingMore, setLoadingMore] = useState(false);
  const [renderLimit, setRenderLimit] = useState(RENDER_STEP);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<ViewFilter>('all');
  // The command palette's "Flags ready to clean up" opens /app?view=cleanup.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('view') === 'cleanup') setView('cleanup');
  }, []);
  const [showQuickstart, setShowQuickstart] = useState(true);
  useEffect(() => {
    if (projectSlug && localStorage.getItem(`toggle:quickstart-dismissed:${projectSlug}`)) setShowQuickstart(false);
  }, [projectSlug]);
  const dismissQuickstart = () => {
    setShowQuickstart(false);
    if (projectSlug) localStorage.setItem(`toggle:quickstart-dismissed:${projectSlug}`, '1');
  };
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archived, setArchived] = useState<FlagListItem[] | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newType, setNewType] = useState<FlagValueType>('boolean');
  const [newClientSide, setNewClientSide] = useState(true);
  const [creating, setCreating] = useState(false);

  const [confirmToggle, setConfirmToggle] = useState<{ flag: FlagListItem; next: boolean } | null>(null);
  const [quickstartSecret, setQuickstartSecret] = useState<{ secret: string; kind: 'server' | 'client' } | null>(null);
  const [mintingKey, setMintingKey] = useState(false);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkConfirm, setBulkConfirm] = useState<{ action: BulkAction; keys: string[] } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const [stale, setStale] = useState<StaleResponse | null>(() =>
    orgSlug && projectSlug ? (peekApi<StaleResponse>(Q.staleFlags(orgSlug, projectSlug)) ?? null) : null,
  );
  const [staleError, setStaleError] = useState(false);

  // When a project has more flags than one list holds, searches and state filters go to the server.
  const [serverView, setServerView] = useState<{ url: string; data: FlagListResponse } | null>(null);
  const [serverLoadingMore, setServerLoadingMore] = useState(false);

  const loadFlags = useCallback(async () => {
    if (!orgSlug || !projectSlug) return;
    const flagsUrl = Q.flags(orgSlug, projectSlug, envKey);
    const cached = peekApi<FlagListResponse>(flagsUrl);
    if (cached) {
      setFlags(cached.flags);
      setNextCursor(cached.nextCursor ?? null);
      setTotal(cached.total ?? cached.flags.length);
    }
    setLoading(!cached);
    try {
      // Both reads go out together; the flag list only waits on itself.
      const [envsRes, flagsRes] = await Promise.all([
        apiGet<{ environments: EnvironmentItem[] }>(Q.envs(orgSlug, projectSlug)),
        apiGet<FlagListResponse>(flagsUrl).catch(() => null),
      ]);
      setEnvironments(envsRes.environments);
      const selectedEnv = pickEnv(envsRes.environments, envKey);
      if (selectedEnv !== envKey) {
        setEnvKey(selectedEnv);
        return;
      }
      if (!flagsRes) throw new Error('Could not load flags. Check your connection and reload the page.');
      setFlags(flagsRes.flags);
      setNextCursor(flagsRes.nextCursor ?? null);
      setTotal(flagsRes.total ?? flagsRes.flags.length);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not load flags', 'bad');
    } finally {
      setLoading(false);
    }
  }, [orgSlug, projectSlug, envKey, toast]);

  useEffect(() => {
    void loadFlags();
  }, [loadFlags]);

  const loadStale = useCallback(async () => {
    if (!orgSlug || !projectSlug) return;
    setStaleError(false);
    try {
      setStale(await apiGet<StaleResponse>(Q.staleFlags(orgSlug, projectSlug)));
    } catch (err) {
      setStaleError(true);
      toast(err instanceof Error ? err.message : 'Could not load cleanup suggestions', 'bad');
    }
  }, [orgSlug, projectSlug, toast]);

  useEffect(() => {
    if (view === 'cleanup') void loadStale();
  }, [view, loadStale]);

  // Usage is extra: the list never waits for it, and a failure just leaves the column blank.
  const usageUrl = orgSlug && projectSlug ? projectUsageUrl(orgSlug, projectSlug, envKey) : null;
  const [usage, setUsage] = useState<{ url: string; data: ProjectUsageResponse } | null>(() => {
    const cached = usageUrl ? peekApi<ProjectUsageResponse>(usageUrl) : undefined;
    return usageUrl && cached ? { url: usageUrl, data: cached } : null;
  });
  useEffect(() => {
    if (!usageUrl) return;
    let cancelled = false;
    apiGet<ProjectUsageResponse>(usageUrl, 60_000)
      .then((data) => {
        if (!cancelled) setUsage({ url: usageUrl, data });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [usageUrl]);
  const usageFlags = usage && usage.url === usageUrl ? usage.data.flags : null;

  const activeEnv = environments.find((e) => e.key === envKey);
  const query = search.trim();
  const complete = nextCursor === null;
  const stateFilter = view === 'on' || view === 'off' ? view : undefined;
  const serverMode = !complete && view !== 'cleanup' && (query !== '' || stateFilter !== undefined);
  const serverUrl =
    serverMode && orgSlug && projectSlug
      ? Q.flagList(orgSlug, projectSlug, envKey, { q: query || undefined, state: stateFilter, limit: SERVER_PAGE })
      : null;

  useEffect(() => {
    if (!serverUrl) return;
    let cancelled = false;
    const cached = peekApi<FlagListResponse>(serverUrl);
    if (cached) setServerView({ url: serverUrl, data: cached });
    const timer = setTimeout(() => {
      apiGet<FlagListResponse>(serverUrl)
        .then((data) => {
          if (!cancelled) setServerView({ url: serverUrl, data });
        })
        .catch((err: unknown) => {
          if (!cancelled) toast(err instanceof Error ? err.message : 'Search failed', 'bad');
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [serverUrl, toast]);

  const filteredFlags = useMemo(() => {
    const q = query.toLowerCase();
    return flags.filter((f) => {
      const enabled = Boolean(f.config?.enabled);
      if (view === 'on' && !enabled) return false;
      if (view === 'off' && enabled) return false;
      if (!q) return true;
      return (
        f.key.toLowerCase().includes(q) ||
        f.name.toLowerCase().includes(q) ||
        (f.description ?? '').toLowerCase().includes(q) ||
        f.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [flags, query, view]);

  const serverData = serverView && serverView.url === serverUrl ? serverView.data : null;
  const rows: FlagListItem[] | null = serverMode ? (serverData?.flags ?? null) : filteredFlags;
  const visibleRows = useMemo(() => (rows ?? []).slice(0, renderLimit), [rows, renderLimit]);
  const moreOnServer = serverMode ? Boolean(serverData?.nextCursor) : !complete && query === '' && !stateFilter;
  const hiddenRendered = (rows?.length ?? 0) - visibleRows.length;

  const staleRows = useMemo(() => {
    const q = query.toLowerCase();
    return (stale?.flags ?? []).filter(
      (f) => !q || f.key.toLowerCase().includes(q) || f.name.toLowerCase().includes(q),
    );
  }, [stale, query]);

  useEffect(() => setRenderLimit(RENDER_STEP), [envKey, view, query]);

  // Selection only ever covers rows on screen, so a bulk action never touches something hidden by a filter.
  const selectableKeys = useMemo(
    () => (view === 'cleanup' ? staleRows.map((f) => f.key) : visibleRows.map((f) => f.key)),
    [view, staleRows, visibleRows],
  );
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const keep = new Set(selectableKeys);
      const next = new Set([...prev].filter((k) => keep.has(k)));
      return next.size === prev.size ? prev : next;
    });
  }, [selectableKeys]);

  const toggleSelected = (key: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const allSelected = selectableKeys.length > 0 && selectableKeys.every((k) => selected.has(k));
  const someSelected = selected.size > 0 && !allSelected;
  const selectAll = (on: boolean) => setSelected(on ? new Set(selectableKeys) : new Set());

  const showMore = async () => {
    if (hiddenRendered > 0) {
      setRenderLimit((n) => n + RENDER_STEP);
      return;
    }
    if (!orgSlug || !projectSlug) return;
    if (serverMode && serverData?.nextCursor && serverUrl) {
      setServerLoadingMore(true);
      try {
        const page = await apiGet<FlagListResponse>(
          Q.flagList(orgSlug, projectSlug, envKey, {
            q: query || undefined,
            state: stateFilter,
            limit: SERVER_PAGE,
            cursor: serverData.nextCursor,
          }),
        );
        setServerView({
          url: serverUrl,
          data: { ...serverData, flags: [...serverData.flags, ...page.flags], nextCursor: page.nextCursor ?? null },
        });
        setRenderLimit((n) => n + RENDER_STEP);
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not load more flags', 'bad');
      } finally {
        setServerLoadingMore(false);
      }
      return;
    }
    if (nextCursor) {
      setLoadingMore(true);
      try {
        const page = await apiGet<FlagListResponse>(
          Q.flagList(orgSlug, projectSlug, envKey, { limit: SERVER_PAGE, cursor: nextCursor }),
        );
        setFlags((prev) => [...prev, ...page.flags]);
        setNextCursor(page.nextCursor ?? null);
        setRenderLimit((n) => n + RENDER_STEP);
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not load more flags', 'bad');
      } finally {
        setLoadingMore(false);
      }
    }
  };

  const copyFlagKey = (key: string) => {
    void navigator.clipboard?.writeText(key);
    toast(`Copied ${key}`);
  };

  const performToggle = async (flag: FlagListItem, next: boolean) => {
    if (!orgSlug || !projectSlug || !activeEnv) return;
    try {
      await apiFetch(
        `/api/orgs/${orgSlug}/projects/${projectSlug}/flags/${flag.key}/environments/${activeEnv.key}`,
        {
          method: 'PUT',
          body: JSON.stringify({ enabled: next }),
        },
      );
      toast(`${flag.key} is ${next ? 'on' : 'off'} in ${activeEnv.name}`);
      await loadFlags();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not change the flag', 'bad');
    }
  };

  const sensitiveEnv = Boolean(activeEnv?.is_protected || activeEnv?.key === 'production');

  const requestToggle = (flag: FlagListItem, next: boolean) => {
    if (sensitiveEnv) {
      setConfirmToggle({ flag, next });
      return;
    }
    void performToggle(flag, next);
  };

  const runBulk = async (action: BulkAction, keys: string[]) => {
    if (!orgSlug || !projectSlug || keys.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch<BulkResponse>(`/api/orgs/${orgSlug}/projects/${projectSlug}/flags/bulk`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          keys,
          ...(action === 'enable' || action === 'disable' ? { env: envKey } : {}),
        }),
      });
      const unchanged = res.results.filter((r) => r.status === 'unchanged').length;
      const failed = res.results.filter((r) => r.status === 'not_found' || r.status === 'quota_exceeded');
      const needReview = res.results.filter((r) => r.status === 'review_required').length;
      const envName = activeEnv?.name ?? envKey;
      if (needReview > 0 && res.updated === 0) {
        toast(`Changes to ${envName} need a review. Open each flag and submit the change for review.`, 'bad');
        return;
      }
      const done =
        action === 'enable'
          ? `Turned on ${plural(res.updated, 'flag')} in ${envName}`
          : action === 'disable'
            ? `Turned off ${plural(res.updated, 'flag')} in ${envName}`
            : action === 'archive'
              ? `Archived ${plural(res.updated, 'flag')}`
              : `Restored ${plural(res.updated, 'flag')}`;
      const extra = [
        unchanged > 0 ? `${unchanged} already ${action === 'enable' ? 'on' : 'off'}` : '',
        failed.length > 0 ? `${failed.length} skipped: ${failed[0]!.message ?? 'not found'}` : '',
        needReview > 0 ? `${needReview} need a review first` : '',
      ].filter(Boolean);
      toast(extra.length > 0 ? `${done}. ${extra.join('. ')}` : done, failed.length > 0 ? 'bad' : undefined);
      setSelected(new Set());
      await Promise.all([
        loadFlags(),
        view === 'cleanup' ? loadStale() : Promise.resolve(),
        archived !== null ? loadArchived() : Promise.resolve(),
      ]);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not change those flags', 'bad');
    } finally {
      setBulkBusy(false);
    }
  };

  const requestBulk = (action: BulkAction, keys: string[]) => {
    if (action === 'archive' || ((action === 'enable' || action === 'disable') && sensitiveEnv)) {
      setBulkConfirm({ action, keys });
      return;
    }
    void runBulk(action, keys);
  };

  const handleCreateFlag = async () => {
    if (!orgSlug || !projectSlug) return;
    setCreating(true);
    try {
      const key = newKey.trim().toLowerCase();
      await apiFetch(`/api/orgs/${orgSlug}/projects/${projectSlug}/flags`, {
        method: 'POST',
        body: JSON.stringify({
          key,
          name: newName.trim(),
          description: newDesc.trim(),
          valueType: newType,
          clientSideAvailable: newClientSide,
        }),
      });
      setCreateOpen(false);
      setNewKey('');
      setKeyTouched(false);
      setNewName('');
      setNewDesc('');
      toast(`Created ${key}. Set who sees it, then copy the snippet.`);
      router.push(`/app/projects/${projectSlug}/flags/${encodeURIComponent(key)}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create the flag', 'bad');
    } finally {
      setCreating(false);
    }
  };

  const loadArchived = useCallback(async () => {
    if (!orgSlug || !projectSlug) return;
    try {
      const res = await apiGet<FlagListResponse>(Q.archivedFlags(orgSlug, projectSlug), 0);
      setArchived(res.flags);
    } catch (err) {
      setArchived([]);
      toast(err instanceof Error ? err.message : 'Could not load archived flags', 'bad');
    }
  }, [orgSlug, projectSlug, toast]);

  const restoreFlag = async (key: string) => {
    if (!orgSlug || !projectSlug) return;
    setRestoring(key);
    try {
      await apiFetch(`/api/orgs/${orgSlug}/projects/${projectSlug}/flags/${encodeURIComponent(key)}/restore`, {
        method: 'POST',
      });
      toast(`Restored ${key}`);
      await Promise.all([loadFlags(), loadArchived()]);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not restore the flag', 'bad');
    } finally {
      setRestoring(null);
    }
  };

  const handleCreateQuickstartKey = async (kind: 'server' | 'client') => {
    if (!orgSlug || !projectSlug) return;
    setMintingKey(true);
    try {
      const targetEnv = environments.find((e) => e.key === 'development')?.key ?? environments[0]?.key ?? 'development';
      const res = await apiFetch<{ secret: string }>(
        `/api/orgs/${orgSlug}/projects/${projectSlug}/environments/${targetEnv}/keys`,
        {
          method: 'POST',
          body: JSON.stringify({ kind, label: kind === 'server' ? 'Quickstart server key' : 'Quickstart browser key' }),
        },
      );
      setQuickstartSecret({ secret: res.secret, kind });
      const line = `${kind === 'server' ? 'TOGGLE_SDK_KEY' : 'NEXT_PUBLIC_TOGGLE_CLIENT_KEY'}=${res.secret}`;
      await navigator.clipboard?.writeText(line).catch(() => {});
      toast('Key created. The .env line is on your clipboard.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create the key', 'bad');
    } finally {
      setMintingKey(false);
    }
  };

  const copyRemovalPrompt = (flag: StaleFlag) => {
    void navigator.clipboard?.writeText(removalPrompt(flag));
    toast(`Copied the removal prompt for ${flag.key}. Paste it into your coding agent.`);
  };

  const isAdmin = auth.role === 'admin';
  const canWrite = isAdmin || auth.role === 'member';
  const canToggleHere = canWrite && !(activeEnv?.is_protected && !isAdmin);
  const appOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://toggle.x1991labs.com';
  const dialogOpen = createOpen || confirmToggle !== null || bulkConfirm !== null;

  useHotkeys(
    [
      { keys: '/', handler: () => searchRef.current?.focus() },
      { keys: 'n', handler: () => canWrite && setCreateOpen(true) },
      { keys: 'escape', handler: () => setSelected(new Set()) },
    ],
    !dialogOpen,
  );

  const onCount = complete ? flags.filter((f) => f.config?.enabled).length : null;
  const envName = activeEnv?.name ?? envKey;
  const flagHref = (key: string) => `/app/projects/${projectSlug ?? 'default'}/flags/${key}`;
  const warm = (key: string) => prefetchPage(`/app/projects/${projectSlug}/flags/${key}`, orgSlug, projectSlug);

  const clearFilters = () => {
    setSearch('');
    setView('all');
  };

  const listSkeleton = (
    <Card className="divide-y divide-line overflow-hidden" aria-busy="true" aria-label="Loading flags">
      {['w-48', 'w-64', 'w-40', 'w-56'].map((w) => (
        <div key={w} className="flex items-center gap-3 p-4">
          <Skeleton className="h-3.5 w-3.5" />
          <Skeleton className={`h-4 max-w-[60%] ${w}`} />
          <Skeleton className="ml-auto h-5 w-9 rounded-full" />
        </div>
      ))}
    </Card>
  );

  const filteredEmpty = () => {
    if (query) {
      return (
        <EmptyState
          title={`No flags match “${query}”`}
          action={<Button onClick={clearFilters}>Clear the search</Button>}
        >
          {stateFilter
            ? `Nothing whose key, name, description or tag contains that is ${stateFilter} in ${envName}.`
            : 'Search looks at flag keys, names, descriptions and tags.'}
        </EmptyState>
      );
    }
    if (view === 'on') {
      return (
        <EmptyState title={`No flags are on in ${envName}`} action={<Button onClick={clearFilters}>Show all flags</Button>}>
          Turn a flag on with its switch, or pick another environment above.
        </EmptyState>
      );
    }
    return (
      <EmptyState title={`Every flag is on in ${envName}`} action={<Button onClick={clearFilters}>Show all flags</Button>}>
        Nothing is switched off here right now.
      </EmptyState>
    );
  };

  const bulkLabel = (action: BulkAction, n: number) =>
    action === 'enable'
      ? `Turn ${plural(n, 'flag')} on in ${envName}?`
      : action === 'disable'
        ? `Turn ${plural(n, 'flag')} off in ${envName}?`
        : `Archive ${plural(n, 'flag')}?`;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-fg">Flags</h1>
          <p className="text-sm text-fg-2">
            {activeProject?.name ?? 'Project'} · ruleset v{activeEnv?.ruleset_version ?? 1}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {environments.length > 0 ? (
            <Segmented
              label="Environment"
              value={envKey}
              onChange={setEnvKey}
              options={environments.map((e) => ({
                value: e.key,
                label: e.is_protected ? `${e.name} (locked)` : e.name,
              }))}
            />
          ) : null}
          {canWrite ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)} title="New flag (N)">
              New flag
            </Button>
          ) : null}
        </div>
      </div>

      {showQuickstart && (flags.length <= 2 || quickstartSecret) ? (
        <Card className="p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="text-sm font-medium text-fg">Quickstart</span>
                <span className="text-xs text-fg-2">
                  Create a key, put it in <code className="font-mono">.env.local</code>, install{' '}
                  <code className="font-mono">@x1991/toggle-sdk</code>, and flip a switch.
                </span>
              </div>
              {quickstartSecret ? (
                <div className="mt-3 space-y-2 rounded-[var(--x-radius)] border border-code-line bg-code-bg p-3 text-code-fg">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 font-mono text-xs break-all">
                      <span className="text-code-muted">
                        {quickstartSecret.kind === 'server' ? 'TOGGLE_SDK_KEY' : 'NEXT_PUBLIC_TOGGLE_CLIENT_KEY'}=
                      </span>
                      {quickstartSecret.secret}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        const name = quickstartSecret.kind === 'server' ? 'TOGGLE_SDK_KEY' : 'NEXT_PUBLIC_TOGGLE_CLIENT_KEY';
                        void navigator.clipboard?.writeText(`${name}=${quickstartSecret.secret}`);
                        toast('.env line copied');
                      }}
                    >
                      Copy .env line
                    </Button>
                  </div>
                  <p className="font-sans text-2xs text-code-muted">
                    You won’t see this key again. Paste it into your gitignored <code className="font-mono">.env.local</code>
                    {quickstartSecret.kind === 'server'
                      ? '; server keys must never reach browser code.'
                      : '; browser keys only receive flags marked for client-side use.'}{' '}
                    Then check it works:
                  </p>
                  <pre className="overflow-x-auto font-mono text-2xs text-code-muted">{`curl ${appOrigin}/api/v1/sdk/verify -H "Authorization: Bearer ${quickstartSecret.secret}"`}</pre>
                </div>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {isAdmin && !quickstartSecret ? (
                <>
                  <Button size="sm" variant="secondary" disabled={mintingKey} onClick={() => void handleCreateQuickstartKey('server')}>
                    {mintingKey ? 'Creating…' : 'Create a server key'}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={mintingKey} onClick={() => void handleCreateQuickstartKey('client')}>
                    Browser key
                  </Button>
                </>
              ) : null}
              <Button size="sm" variant="ghost" onClick={dismissQuickstart}>
                Dismiss
              </Button>
            </div>
          </div>
          <div className="mt-4 border-t border-line pt-4">
            <AgentSetupCard borderless projectSlug={projectSlug} envKey={activeEnv?.key} />
          </div>
        </Card>
      ) : null}

      {activeEnv && sensitiveEnv ? (
        <div className="flex items-start gap-2 rounded-[var(--x-radius)] border border-warn/35 bg-warn-soft px-3.5 py-2 text-xs font-medium text-fg">
          <ShieldAlert className="mt-px h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
          <span>
            {activeEnv.is_protected
              ? `${activeEnv.name} is locked. Only admins can change flags here, and every change asks you to confirm first.`
              : `You’re in ${activeEnv.name}. Switching a flag here changes what your users get, and asks you to confirm first.`}
          </span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Input
            ref={searchRef}
            type="search"
            placeholder="Search keys, names, descriptions and tags"
            aria-label="Search flags"
            aria-keyshortcuts="/"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && search) {
                e.preventDefault();
                setSearch('');
              }
            }}
            className="pr-8"
          />
          {!search ? (
            <span className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 sm:block">
              <Kbd>/</Kbd>
            </span>
          ) : null}
        </div>
        <Segmented
          size="sm"
          label="Show flags"
          value={view}
          onChange={setView}
          options={[
            { value: 'all', label: `All (${total})` },
            { value: 'on', label: onCount === null ? 'On' : `On (${onCount})` },
            { value: 'off', label: onCount === null ? 'Off' : `Off (${flags.length - onCount})` },
            {
              value: 'cleanup',
              label: stale ? `Cleanup (${stale.flags.length})` : 'Cleanup',
              title: 'Flags that look finished and can come out of your code',
            },
          ]}
        />
      </div>

      {view === 'cleanup' ? (
        <section aria-labelledby="cleanup-heading" className="space-y-3">
          <div className="space-y-1">
            <h2 id="cleanup-heading" className="text-sm font-medium text-fg">
              Ready to remove
            </h2>
            <p className="max-w-2xl text-xs text-fg-2">
              Flags nobody has changed in {stale?.days ?? 30} days that serve one value to everyone, haven’t been
              evaluated lately, or were marked temporary. Copy the prompt into your coding agent to take the flag out of
              your code, then archive it here.
              {stale && !stale.telemetry ? ' Evaluation counts show up once your SDKs report usage.' : ''}
            </p>
          </div>
          {stale === null ? (
            staleError ? (
              <EmptyState title="Couldn’t load cleanup suggestions" action={<Button onClick={() => void loadStale()}>Try again</Button>}>
                Check your connection, then try again.
              </EmptyState>
            ) : (
              listSkeleton
            )
          ) : staleRows.length === 0 ? (
            query ? (
              <EmptyState title={`No cleanup suggestions match “${query}”`} action={<Button onClick={() => setSearch('')}>Clear the search</Button>} />
            ) : (
              <EmptyState title="Nothing to clean up" action={<Button onClick={clearFilters}>Show all flags</Button>}>
                No flag has gone {stale.days} days unchanged while serving one value to everyone. Check back after your
                next rollout finishes.
              </EmptyState>
            )
          ) : (
            <Card className="divide-y divide-line overflow-hidden">
              <div className="flex items-center gap-3 bg-surface px-4 py-2 text-2xs font-medium text-fg-3">
                <Checkbox checked={allSelected} indeterminate={someSelected} onChange={selectAll} label="Select all suggestions" />
                <span>{plural(staleRows.length, 'suggestion')}</span>
              </div>
              {staleRows.map((flag) => (
                <div key={flag.key} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span className="pt-0.5">
                      <Checkbox
                        checked={selected.has(flag.key)}
                        onChange={(on) => toggleSelected(flag.key, on)}
                        label={`Select ${flag.key}`}
                      />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link
                          href={flagHref(flag.key)}
                          onMouseEnter={() => warm(flag.key)}
                          onFocus={() => warm(flag.key)}
                          className="truncate font-mono text-sm font-medium text-fg hover:underline"
                        >
                          {flag.key}
                        </Link>
                        <button
                          type="button"
                          onClick={() => copyFlagKey(flag.key)}
                          aria-label={`Copy flag key ${flag.key}`}
                          className="rounded-[var(--x-radius-sm)] p-1 text-fg-3 hover:bg-hover hover:text-fg"
                        >
                          <Copy className="h-3 w-3" aria-hidden="true" />
                        </button>
                        {!flag.temporary ? <Badge outline>Permanent</Badge> : null}
                      </div>
                      <p className="text-xs text-fg-3">{flag.name}</p>
                      <ul className="mt-1.5 space-y-0.5 text-xs text-fg-2">
                        {flag.reasons.map((r) => (
                          <li key={r}>{r}</li>
                        ))}
                        {flag.evaluations && flag.evaluations.total > 0 ? (
                          <li className="text-fg-3">
                            {flag.evaluations.total.toLocaleString()} evaluations in the last 30 days
                            {Object.keys(flag.evaluations.byVariation).length > 1
                              ? ` (${Object.entries(flag.evaluations.byVariation)
                                  .map(([v, n]) => `${v} ${n.toLocaleString()}`)
                                  .join(', ')})`
                              : ''}
                          </li>
                        ) : null}
                      </ul>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 pl-[26px] sm:pl-0">
                    <Button size="sm" variant="secondary" onClick={() => copyRemovalPrompt(flag)}>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      {flag.serving ? 'Copy removal prompt' : 'Copy usage prompt'}
                    </Button>
                    {isAdmin ? (
                      <Button size="sm" variant="ghost" disabled={bulkBusy} onClick={() => requestBulk('archive', [flag.key])}>
                        Archive
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </Card>
          )}
        </section>
      ) : loading || (serverMode && rows === null) ? (
        listSkeleton
      ) : !rows || rows.length === 0 ? (
        flags.length > 0 || serverMode ? (
          filteredEmpty()
        ) : (
          <EmptyState
            title="No flags yet"
            action={
              canWrite ? (
                <Button variant="primary" onClick={() => setCreateOpen(true)}>
                  Create your first flag
                </Button>
              ) : null
            }
          >
            {canWrite
              ? 'Wrap a change in a flag, then roll it out to a percentage of users or a segment.'
              : 'An admin or member of this workspace can create the first flag.'}
          </EmptyState>
        )
      ) : (
        <>
          {/* Phones and small tablets: stacked rows */}
          <Card className="divide-y divide-line overflow-hidden md:hidden">
            <div className="flex items-center gap-3 bg-surface px-4 py-2 text-2xs font-medium text-fg-3">
              <Checkbox checked={allSelected} indeterminate={someSelected} onChange={selectAll} label="Select all shown flags" />
              <span>
                {serverMode
                  ? `${plural(serverData?.total ?? rows.length, 'match')}`
                  : `${plural(rows.length, 'flag')}${query || stateFilter ? ' shown' : ''}`}
              </span>
            </div>
            {visibleRows.map((flag) => {
              const enabled = Boolean(flag.config?.enabled);
              return (
                <div key={flag.id} className="flex gap-3 p-4">
                  <span className="pt-[3px]">
                    <Checkbox
                      checked={selected.has(flag.key)}
                      onChange={(on) => toggleSelected(flag.key, on)}
                      label={`Select ${flag.key}`}
                    />
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <StatusDot tone={enabled ? 'ok' : 'neutral'} shape={enabled ? 'filled' : 'ring'} />
                          <Link
                            href={flagHref(flag.key)}
                            prefetch
                            onMouseEnter={() => warm(flag.key)}
                            onFocus={() => warm(flag.key)}
                            className="truncate font-mono text-sm font-medium text-fg hover:underline"
                          >
                            {flag.key}
                          </Link>
                          <button
                            type="button"
                            onClick={() => copyFlagKey(flag.key)}
                            aria-label={`Copy flag key ${flag.key}`}
                            className="rounded-[var(--x-radius-sm)] p-1.5 text-fg-3 hover:bg-hover hover:text-fg"
                          >
                            <Copy className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                        <p className="mt-0.5 pl-5 text-xs text-fg-2">{flag.name}</p>
                      </div>
                      <Switch
                        checked={enabled}
                        disabled={!canToggleHere}
                        onCheckedChange={(next) => requestToggle(flag, next)}
                        label={`Turn ${flag.key} ${enabled ? 'off' : 'on'} in ${envName}`}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pl-5 font-mono text-2xs text-fg-2">
                      <Badge outline>{flag.value_type}</Badge>
                      <span>{summarizeServe(flag.config?.default_serve)}</span>
                      <Badge>{flag.client_side_available ? 'Client and server' : 'Server only'}</Badge>
                    </div>
                    {usageFlags?.[flag.key] ? (
                      <p className="pl-5 font-sans text-2xs text-fg-3">
                        {usageFlags[flag.key]!.last7 > 0 ? (
                          <span title={`${fullNumber.format(usageFlags[flag.key]!.last7)} evaluations in the last 7 days`}>
                            {compactNumber.format(usageFlags[flag.key]!.last7)} evaluations in the last 7 days
                          </span>
                        ) : (
                          'No evaluations in the last 7 days'
                        )}
                      </p>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </Card>

          {/* Desktop and large tablets: table */}
          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-surface text-2xs font-medium text-fg-3">
                  <th className="w-10 py-2.5 pl-4 pr-0">
                    <Checkbox checked={allSelected} indeterminate={someSelected} onChange={selectAll} label="Select all shown flags" />
                  </th>
                  <th className="px-4 py-2.5">Flag</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Default</th>
                  <th className="px-4 py-2.5">Exposure</th>
                  <th className="whitespace-nowrap px-4 py-2.5 text-right">
                    <span title={`Evaluations in ${envName} in the last 7 days, from SDK telemetry`}>Last 7 days</span>
                  </th>
                  <th className="px-4 py-2.5 text-right">State</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((flag) => {
                  const enabled = Boolean(flag.config?.enabled);
                  const isSelected = selected.has(flag.key);
                  return (
                    <tr
                      key={flag.id}
                      className={`border-b border-line last:border-b-0 ${isSelected ? 'bg-hover/60' : 'hover:bg-hover/50'}`}
                    >
                      <td className="w-10 py-3 pl-4 pr-0 align-top">
                        <span className="inline-flex pt-[3px]">
                          <Checkbox checked={isSelected} onChange={(on) => toggleSelected(flag.key, on)} label={`Select ${flag.key}`} />
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <StatusDot tone={enabled ? 'ok' : 'neutral'} shape={enabled ? 'filled' : 'ring'} />
                          <Link
                            href={flagHref(flag.key)}
                            prefetch
                            onMouseEnter={() => warm(flag.key)}
                            onFocus={() => warm(flag.key)}
                            className="font-mono text-sm font-medium text-fg hover:underline"
                          >
                            {flag.key}
                          </Link>
                          <button
                            type="button"
                            onClick={() => copyFlagKey(flag.key)}
                            aria-label={`Copy flag key ${flag.key}`}
                            title="Copy key"
                            className="rounded-[var(--x-radius-sm)] p-1 text-fg-3 hover:bg-hover hover:text-fg"
                          >
                            <Copy className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                        <p className="mt-0.5 pl-5 text-xs text-fg-3">{flag.name}</p>
                      </td>
                      <td className="px-4 py-3">
                        <Badge outline className="font-mono">
                          {flag.value_type}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-fg-2">
                        {summarizeServe(flag.config?.default_serve)}
                        {flag.config && flag.config.rules.length > 0 ? (
                          <span className="ml-2 text-fg-3">· {plural(flag.config.rules.length, 'rule')}</span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <Badge>{flag.client_side_available ? 'Client and server' : 'Server only'}</Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {usageFlags?.[flag.key] ? (
                          <span
                            className="inline-flex items-end justify-end gap-2"
                            title={`${fullNumber.format(usageFlags[flag.key]!.last7)} evaluations in ${envName} in the last 7 days`}
                          >
                            <Sparkline values={usageFlags[flag.key]!.sparkline} />
                            <span className={`min-w-[3.5ch] text-xs leading-none tabular-nums ${usageFlags[flag.key]!.last7 > 0 ? 'text-fg-2' : 'text-fg-3'}`}>
                              {compactNumber.format(usageFlags[flag.key]!.last7)}
                            </span>
                            <span className="sr-only">evaluations in the last 7 days</span>
                          </span>
                        ) : (
                          <span className="text-xs text-fg-3">
                            <span aria-hidden="true">–</span>
                            <span className="sr-only">No usage yet</span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <span className="text-xs text-fg-3">{enabled ? 'On' : 'Off'}</span>
                          <Switch
                            checked={enabled}
                            disabled={!canToggleHere}
                            onCheckedChange={(next) => requestToggle(flag, next)}
                            label={`Turn ${flag.key} ${enabled ? 'off' : 'on'} in ${envName}`}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>

          {hiddenRendered > 0 || moreOnServer ? (
            <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-fg-3">
              <span>
                Showing {visibleRows.length} of {serverMode ? (serverData?.total ?? rows.length) : query || stateFilter ? rows.length : total}
              </span>
              <Button size="sm" variant="secondary" disabled={loadingMore || serverLoadingMore} onClick={() => void showMore()}>
                {loadingMore || serverLoadingMore ? 'Loading…' : 'Show more'}
              </Button>
            </div>
          ) : null}
        </>
      )}

      {selected.size > 0 ? (
        <div className="sticky bottom-4 z-20 flex justify-center">
          <div
            role="toolbar"
            aria-label="Bulk actions"
            className="flex max-w-full flex-wrap items-center gap-1.5 rounded-[var(--x-radius-lg)] border border-line-strong bg-raised px-3 py-2 shadow-[var(--x-shadow-pop)]"
          >
            <span className="px-1 text-xs font-medium text-fg" aria-live="polite">
              {selected.size} selected
            </span>
            <span className="text-fg-3" aria-hidden="true">
              ·
            </span>
            {canWrite ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={bulkBusy || !canToggleHere}
                  title={canToggleHere ? `Turn on in ${envName}` : `Only admins can change flags in ${envName}`}
                  onClick={() => requestBulk('enable', [...selected])}
                >
                  Turn on
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={bulkBusy || !canToggleHere}
                  title={canToggleHere ? `Turn off in ${envName}` : `Only admins can change flags in ${envName}`}
                  onClick={() => requestBulk('disable', [...selected])}
                >
                  Turn off
                </Button>
              </>
            ) : null}
            {isAdmin ? (
              <Button size="sm" variant="ghost" disabled={bulkBusy} onClick={() => requestBulk('archive', [...selected])}>
                Archive
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} title="Clear selection (Esc)">
              Clear
            </Button>
          </div>
        </div>
      ) : null}

      <details
        className="group rounded-[var(--x-radius-lg)] border border-line"
        open={archivedOpen}
        onToggle={(e) => {
          const open = (e.currentTarget as HTMLDetailsElement).open;
          setArchivedOpen(open);
          if (open && archived === null) void loadArchived();
        }}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm text-fg-2 hover:text-fg [&::-webkit-details-marker]:hidden">
          <span>Archived flags</span>
          <span className="text-xs text-fg-3 group-open:hidden">Show</span>
          <span className="hidden text-xs text-fg-3 group-open:inline">Hide</span>
        </summary>
        <div className="border-t border-line">
          {archived === null ? (
            <div className="p-4">
              <Skeleton className="h-5 w-48" />
            </div>
          ) : archived.length === 0 ? (
            <p className="px-4 py-3 text-sm text-fg-2">Nothing archived. Archived flags show up here and can be restored.</p>
          ) : (
            <ul className="divide-y divide-line">
              {archived.map((flag) => (
                <li key={flag.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <div className="font-mono text-sm text-fg-2">{flag.key}</div>
                    <div className="text-xs text-fg-3">{flag.name}</div>
                  </div>
                  {isAdmin ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={restoring === flag.key}
                      onClick={() => void restoreFlag(flag.key)}
                    >
                      {restoring === flag.key ? 'Restoring…' : 'Restore'}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create feature flag"
        description="Flag keys are permanent identifiers used by your SDKs."
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!newKey.trim() || !newName.trim() || creating} onClick={handleCreateFlag}>
              {creating ? 'Creating…' : 'Create flag'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Name" htmlFor="new-flag-name">
            <Input
              id="new-flag-name"
              placeholder="Express checkout"
              autoFocus
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                if (!keyTouched) {
                  setNewKey(
                    e.target.value
                      .toLowerCase()
                      .replace(/[^a-z0-9._-]+/g, '-')
                      .replace(/^-+|-+$/g, ''),
                  );
                }
              }}
            />
          </Field>
          <Field label="Flag key" htmlFor="new-flag-key" hint="Lowercase letters, digits, dots, underscores, or hyphens.">
            <Input
              id="new-flag-key"
              className="font-mono"
              placeholder="express-checkout"
              value={newKey}
              onChange={(e) => {
                setKeyTouched(true);
                setNewKey(e.target.value);
              }}
            />
          </Field>
          <Field label="Value type" htmlFor="new-flag-type">
            <Select id="new-flag-type" value={newType} onChange={(e) => setNewType(e.target.value as FlagValueType)}>
              <option value="boolean">boolean (true / false)</option>
              <option value="string">string</option>
              <option value="number">number</option>
              <option value="json">json object</option>
            </Select>
          </Field>
          <Field label="Description" htmlFor="new-flag-desc">
            <Input
              id="new-flag-desc"
              placeholder="What does this flag gate?"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
          </Field>
          <label className="flex items-center justify-between rounded-[var(--x-radius)] border border-line bg-surface px-3 py-2 text-xs">
            <span>
              Send to client-side keys (<code className="font-mono">tgl_cli_</code>)
            </span>
            <Switch checked={newClientSide} onCheckedChange={setNewClientSide} label="Client side available" />
          </label>
        </div>
      </Dialog>

      <Dialog
        open={confirmToggle !== null}
        onClose={() => setConfirmToggle(null)}
        title={confirmToggle ? `Turn ${confirmToggle.flag.key} ${confirmToggle.next ? 'on' : 'off'} in ${envName}?` : ''}
        description={
          confirmToggle
            ? `This changes what your users get in ${envName}. You can switch it back at any time.`
            : undefined
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmToggle(null)}>
              Cancel
            </Button>
            <Button
              variant={confirmToggle?.next ? 'primary' : 'danger'}
              onClick={() => {
                if (confirmToggle) {
                  void performToggle(confirmToggle.flag, confirmToggle.next);
                  setConfirmToggle(null);
                }
              }}
            >
              {confirmToggle?.next ? 'Turn on' : 'Turn off'}
            </Button>
          </>
        }
      />

      <Dialog
        open={bulkConfirm !== null}
        onClose={() => setBulkConfirm(null)}
        title={bulkConfirm ? bulkLabel(bulkConfirm.action, bulkConfirm.keys.length) : ''}
        description={
          bulkConfirm
            ? bulkConfirm.action === 'archive'
              ? 'Archived flags stop being sent to your SDKs in every environment, so your code gets the fallback value you pass in. You can restore them from Archived flags.'
              : `This changes what your users get in ${envName}. You can switch them back at any time.`
            : undefined
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setBulkConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant={bulkConfirm?.action === 'enable' ? 'primary' : 'danger'}
              disabled={bulkBusy}
              onClick={() => {
                if (bulkConfirm) {
                  void runBulk(bulkConfirm.action, bulkConfirm.keys);
                  setBulkConfirm(null);
                }
              }}
            >
              {bulkConfirm?.action === 'enable'
                ? 'Turn on'
                : bulkConfirm?.action === 'disable'
                  ? 'Turn off'
                  : `Archive ${plural(bulkConfirm?.keys.length ?? 0, 'flag')}`}
            </Button>
          </>
        }
      >
        {bulkConfirm ? (
          <ul className="max-h-40 space-y-0.5 overflow-auto font-mono text-xs text-fg-2">
            {bulkConfirm.keys.slice(0, 20).map((k) => (
              <li key={k}>{k}</li>
            ))}
            {bulkConfirm.keys.length > 20 ? <li className="font-sans text-fg-3">and {bulkConfirm.keys.length - 20} more</li> : null}
          </ul>
        ) : null}
      </Dialog>
    </div>
  );
}
