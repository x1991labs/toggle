'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Check, Copy, Lock } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Field,
  Input,
  Kbd,
  Segmented,
  Select,
  Skeleton,
  Switch,
  Textarea,
  useHotkeys,
  useToast,
} from '@x1991/ui';
import type {
  EvaluationDetail,
  FlagValueType,
  JsonValue,
  Prerequisite,
  ServeSpec,
  TargetingRule,
  Variation,
} from '@x1991/toggle-engine';
import { ApiClientError, apiFetch, apiGet, peekApi } from '@/lib/client-api';
import { ruleName, summarizeTargeting } from '@/lib/flag-describe';
import { Q } from '@/lib/workspace-queries';
import { useWorkspace } from '@/app/app/workspace-shell';
import { ChipInput } from '@/components/flag-detail/chip-input';
import { CopyDialog } from '@/components/flag-detail/copy-dialog';
import { RulesEditor, firstRuleProblem, type SegmentOption } from '@/components/flag-detail/rule-editor';
import {
  PastRollouts,
  RolloutPlanCard,
  RolloutPlanDialog,
  isActivePlan,
  type RolloutPlan,
} from '@/components/flag-detail/rollout-plans';
import { ScheduleDialog, ScheduledList, type DraftPayload, type ScheduleItem } from '@/components/flag-detail/schedules';
import { ServeEditor } from '@/components/flag-detail/serve-editor';
import {
  PendingRequestsForFlag,
  ReviewRequiredNotice,
  SubmitForReviewDialog,
} from '@/components/flag-detail/review-dialog';
import { UsageCard } from '@/components/flag-detail/usage-card';

interface FlagConfigItem {
  environment_id: string;
  env_key: string;
  env_name: string;
  is_protected: boolean;
  /** Changes here need review; only admins can plan rollouts. Absent before that setting exists. */
  requires_review?: boolean;
  /** Changes here need a review right now: the setting is on and the plan includes it. */
  review_enforced?: boolean;
  enabled: boolean;
  off_variation: string;
  default_serve: ServeSpec;
  targets: Record<string, string[]>;
  rules: TargetingRule[];
  prerequisites: Prerequisite[];
  version: number;
}

interface FlagDetailResponse {
  flag: {
    id: string;
    key: string;
    name: string;
    description: string;
    value_type: FlagValueType;
    variations: Variation[];
    client_side_available: boolean;
  };
  configs: FlagConfigItem[];
}

interface AuditEvent {
  id: string;
  actor_email: string | null;
  actor_id: string | null;
  summary: string;
  created_at: number;
}

interface TargetingHints {
  attributes: string[];
  segments: Record<string, SegmentOption[]>;
}

const REASON_TEXT: Record<EvaluationDetail['reason'], string> = {
  OFF: 'Targeting is off, so the off variation is served.',
  TARGET_MATCH: 'This user is listed under individual targets.',
  RULE_MATCH: 'This user matched a targeting rule.',
  PREREQUISITE_FAILED: 'A prerequisite flag did not serve the required variation.',
  FALLTHROUGH: 'No target or rule matched, so the “everyone else” setting applied.',
  FLAG_NOT_FOUND: 'This flag is not in the published rules for this environment yet.',
  TYPE_MISMATCH: 'The served value does not match the flag type.',
  ERROR: 'Evaluation failed; the code default would be used.',
};

function timeAgo(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(ms).toLocaleDateString();
}

function codeSnippets(key: string, type: FlagValueType, fallback: JsonValue, clientSide: boolean) {
  const method = type === 'boolean' ? 'bool' : type;
  const literal = JSON.stringify(fallback);
  const server = `const value = toggle.${method}('${key}', ${literal}, { key: user.id });`;
  const react = `const value = useFlag('${key}', ${literal});`;
  return clientSide ? { server, react } : { server, react: null };
}

/** JSON with sorted keys, so saved and edited configs compare equal regardless of key order. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

function normalizeTargets(input: Record<string, string[]>, vars: Variation[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const v of vars) {
    const items = (input[v.key] ?? []).map((s) => s.trim()).filter(Boolean);
    if (items.length > 0) out[v.key] = items;
  }
  return out;
}

/** Trimmed rule names; an empty name is no name, so the rule shows as "Rule N". */
function normalizeRules(rules: TargetingRule[]): TargetingRule[] {
  return rules.map((r) => {
    const { description, ...rest } = r;
    const name = description?.trim();
    return name ? { ...rest, description: name } : rest;
  });
}

function savedTargeting(cfg: FlagConfigItem, vars: Variation[]): DraftPayload {
  return {
    enabled: cfg.enabled,
    offVariation: cfg.off_variation,
    defaultServe: cfg.default_serve,
    targets: normalizeTargets(cfg.targets ?? {}, vars),
    rules: normalizeRules(cfg.rules ?? []),
    prerequisites: cfg.prerequisites ?? [],
  };
}

export default function FlagDetailPage() {
  const params = useParams<{ project: string; flag: string }>();
  const router = useRouter();
  const { auth } = useWorkspace();
  const toast = useToast();

  const [detail, setDetail] = useState<FlagDetailResponse | null>(null);
  const [envKey, setEnvKey] = useState<string>('development');
  const [saving, setSaving] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [pendingEnvKey, setPendingEnvKey] = useState<string | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [cancelPlanOpen, setCancelPlanOpen] = useState(false);

  // Editable environment config state
  const [enabled, setEnabled] = useState(false);
  const [offVariation, setOffVariation] = useState('');
  const [defaultServe, setDefaultServe] = useState<ServeSpec>({ kind: 'variation', variation: '' });
  const [targets, setTargets] = useState<Record<string, string[]>>({});
  const [rules, setRules] = useState<TargetingRule[]>([]);
  const [prerequisites, setPrerequisites] = useState<Prerequisite[]>([]);

  // Live evaluation debugger
  const [evalKey, setEvalKey] = useState('user_123');
  const [evalAttrsJson, setEvalAttrsJson] = useState('{\n  "plan": "pro",\n  "email": "ada@x1991labs.com",\n  "appVersion": "2.4.0"\n}');
  const [evalResult, setEvalResult] = useState<{
    rulesetVersion: number;
    draft?: boolean;
    result: EvaluationDetail;
  } | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [history, setHistory] = useState<AuditEvent[] | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewStamp, setReviewStamp] = useState(0);
  const [copiedSnippet, setCopiedSnippet] = useState<string | null>(null);
  const [hints, setHints] = useState<TargetingHints | null>(null);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [plans, setPlans] = useState<RolloutPlan[]>([]);

  const orgSlug = auth.org?.slug;
  const appliedRef = useRef('');
  const dirtyRef = useRef(false);

  const hydrateEnv = useCallback((cfg: FlagConfigItem) => {
    // Copies, so edits never touch the saved config they are compared with.
    setEnabled(cfg.enabled);
    setOffVariation(cfg.off_variation);
    setDefaultServe(structuredClone(cfg.default_serve));
    setTargets(structuredClone(cfg.targets ?? {}));
    setRules(structuredClone(cfg.rules ?? []));
    setPrerequisites(structuredClone(cfg.prerequisites ?? []));
  }, []);

  const load = useCallback(
    async (force = false) => {
      if (!orgSlug) return;
      try {
        const url = Q.flag(orgSlug, params.project, params.flag);
        const apply = (res: FlagDetailResponse) => {
          // Re-applying identical data would overwrite edits made in the meantime.
          const signature = `${envKey}:${JSON.stringify(res)}`;
          if (signature === appliedRef.current && !force) return;
          appliedRef.current = signature;
          setDetail(res);
          const selected = res.configs.find((c) => c.env_key === envKey) ?? res.configs[0];
          if (selected) {
            if (selected.env_key !== envKey) setEnvKey(selected.env_key);
            // A background refresh (say, a scheduled change going live) keeps unsaved edits.
            if (force || !dirtyRef.current || selected.env_key !== envKey) hydrateEnv(selected);
          }
        };
        const cached = force ? undefined : peekApi<FlagDetailResponse>(url);
        if (cached) apply(cached);
        apply(await apiGet<FlagDetailResponse>(url, force ? 0 : undefined));
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to load flag', 'bad');
      }
    },
    [orgSlug, params.project, params.flag, envKey, hydrateEnv, toast],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const loadSchedules = useCallback(async () => {
    if (!orgSlug) return;
    try {
      const res = await apiGet<{ schedules: ScheduleItem[] }>(
        `/api/orgs/${orgSlug}/projects/${params.project}/flags/${params.flag}/schedules`,
        0,
      );
      setSchedules(res.schedules);
    } catch {
      // The rest of the page works without the list; it shows again on the next load.
    }
  }, [orgSlug, params.project, params.flag]);

  const loadPlans = useCallback(async () => {
    if (!orgSlug) return;
    try {
      const res = await apiGet<{ plans: RolloutPlan[] }>(
        `/api/orgs/${orgSlug}/projects/${params.project}/flags/${params.flag}/rollout-plans`,
        0,
      );
      setPlans(res.plans);
    } catch {
      // The page works without plans; they show again on the next load.
    }
  }, [orgSlug, params.project, params.flag]);

  const loadHints = useCallback(async () => {
    if (!orgSlug) return;
    try {
      setHints(
        await apiGet<TargetingHints>(`/api/orgs/${orgSlug}/projects/${params.project}/flags/${params.flag}/targeting-hints`),
      );
    } catch {
      setHints({ attributes: [], segments: {} });
    }
  }, [orgSlug, params.project, params.flag]);

  useEffect(() => {
    void loadSchedules();
    void loadPlans();
    void loadHints();
  }, [loadSchedules, loadPlans, loadHints]);

  // When the next scheduled change or rollout step is due, refresh so the page shows it live.
  const nextDue = Math.min(
    schedules.filter((s) => s.status === 'pending').reduce((m, s) => Math.min(m, s.runAt), Infinity),
    plans.reduce((m, p) => (p.status === 'running' && p.nextStepAt !== null ? Math.min(m, p.nextStepAt) : m), Infinity),
  );
  useEffect(() => {
    if (!Number.isFinite(nextDue)) return;
    const wait = Math.min(Math.max(nextDue - Date.now() + 1500, 1000), 6 * 60 * 60 * 1000);
    const timer = setTimeout(() => {
      void Promise.all([loadSchedules(), loadPlans()]).then(() => load());
    }, wait);
    return () => clearTimeout(timer);
  }, [nextDue, load, loadSchedules, loadPlans]);

  const flagId = detail?.flag.id;
  const historyStamp = `${detail?.configs.map((c) => c.version).join(',')}|${schedules.map((s) => `${s.id}:${s.status}`).join(',')}|${plans.map((p) => `${p.id}:${p.status}:${p.updatedAt}`).join(',')}`;
  useEffect(() => {
    if (!orgSlug || !flagId) return;
    let cancelled = false;
    apiGet<{ events: AuditEvent[] }>(`/api/orgs/${orgSlug}/audit?resourceId=${encodeURIComponent(flagId)}&limit=6`, 0)
      .then((res) => {
        if (!cancelled) setHistory(res.events);
      })
      .catch(() => {
        if (!cancelled) setHistory([]);
      });
    return () => {
      cancelled = true;
    };
  }, [orgSlug, flagId, historyStamp]);

  const activeCfg = detail?.configs.find((c) => c.env_key === envKey);
  const isViewer = auth.role === 'viewer';
  const canEditEnv = auth.role === 'admin' || (auth.role === 'member' && !activeCfg?.is_protected);
  const lockReason = isViewer
    ? 'Viewers can’t change targeting. Ask an admin for member access.'
    : !canEditEnv && activeCfg
      ? `Only admins can change ${activeCfg.env_name}.`
      : null;

  const draft: DraftPayload | null = useMemo(() => {
    if (!detail) return null;
    return {
      enabled,
      offVariation,
      defaultServe,
      targets: normalizeTargets(targets, detail.flag.variations),
      rules: normalizeRules(rules),
      prerequisites,
    };
  }, [defaultServe, detail, enabled, offVariation, prerequisites, rules, targets]);

  const isDirty = useMemo(() => {
    if (!activeCfg || !detail || !draft) return false;
    return stableStringify(draft) !== stableStringify(savedTargeting(activeCfg, detail.flag.variations));
  }, [activeCfg, detail, draft]);
  dirtyRef.current = isDirty;

  const needsReview = activeCfg?.review_enforced === true;
  // Turning the flag off and changing nothing else skips review (the kill switch).
  const turnOffOnly = useMemo(() => {
    if (!activeCfg || !detail || !draft || draft.enabled) return false;
    const saved = savedTargeting(activeCfg, detail.flag.variations);
    return saved.enabled && stableStringify({ ...draft, enabled: true }) === stableStringify(saved);
  }, [activeCfg, detail, draft]);
  const submitsForReview = needsReview && !turnOffOnly;
  const publishLabel = submitsForReview ? 'Submit for review…' : 'Save & publish';

  const saveConfig = useCallback(async () => {
    if (!orgSlug || !detail || !activeCfg || !draft) return;
    const problem = firstRuleProblem(rules);
    if (problem) {
      toast(problem, 'bad');
      return;
    }
    if (submitsForReview) {
      setReviewOpen(true);
      return;
    }
    setSaving(true);
    try {
      await apiFetch(
        `/api/orgs/${orgSlug}/projects/${params.project}/flags/${detail.flag.key}/environments/${activeCfg.env_key}`,
        { method: 'PUT', body: JSON.stringify(draft) },
      );
      toast(`Saved & published ruleset for ${activeCfg.env_name}`);
      await load(true);
      // A hand edit to "everyone else" pauses an active rollout plan; show that straight away.
      void loadPlans();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'review_required') {
        // Review was switched on since this page loaded.
        setReviewOpen(true);
        void load(true);
        return;
      }
      toast(err instanceof Error ? err.message : 'Failed to save targeting rules', 'bad');
    } finally {
      setSaving(false);
    }
  }, [activeCfg, detail, draft, load, loadPlans, orgSlug, params.project, rules, submitsForReview, toast]);

  useHotkeys([
    {
      keys: 'mod+s',
      inInputs: true,
      handler: () => {
        if (isDirty && canEditEnv && !saving) void saveConfig();
      },
    },
  ]);

  const toggleClientAvailable = async (next: boolean) => {
    if (!orgSlug || !detail) return;
    try {
      await apiFetch(`/api/orgs/${orgSlug}/projects/${params.project}/flags/${detail.flag.key}`, {
        method: 'PATCH',
        body: JSON.stringify({ clientSideAvailable: next }),
      });
      toast(`Client-side availability ${next ? 'enabled' : 'disabled'}`);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Update failed', 'bad');
    }
  };

  const runDebugger = async () => {
    if (!orgSlug || !detail || !activeCfg) return;
    let attributes: Record<string, unknown> = {};
    try {
      attributes = JSON.parse(evalAttrsJson || '{}') as Record<string, unknown>;
    } catch {
      toast('Attributes must be valid JSON', 'bad');
      return;
    }
    setEvaluating(true);
    try {
      const res = await apiFetch<{ rulesetVersion: number; draft?: boolean; result: EvaluationDetail }>(
        `/api/orgs/${orgSlug}/projects/${params.project}/environments/${activeCfg.env_key}/evaluate`,
        {
          method: 'POST',
          body: JSON.stringify({
            flagKey: detail.flag.key,
            defaultValue: detail.flag.variations[0]?.value ?? false,
            draft: isDirty ? draft : undefined,
            context: { key: evalKey || 'anonymous', attributes },
          }),
        },
      );
      setEvalResult(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Evaluation failed', 'bad');
    } finally {
      setEvaluating(false);
    }
  };

  const archiveFlag = async () => {
    if (!orgSlug || !detail) return;
    try {
      await apiFetch(`/api/orgs/${orgSlug}/projects/${params.project}/flags/${detail.flag.key}`, {
        method: 'DELETE',
      });
      toast(`Archived ${detail.flag.key}`);
      router.push('/app');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to archive flag', 'bad');
    }
  };

  const cancelScheduled = async (s: ScheduleItem) => {
    if (!orgSlug) return;
    try {
      await apiFetch(`/api/orgs/${orgSlug}/projects/${params.project}/flags/${params.flag}/schedules/${s.id}`, {
        method: 'DELETE',
      });
      toast(`Cancelled: ${s.summary.toLowerCase()} in ${s.envName}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Couldn’t cancel that change', 'bad');
    }
    await loadSchedules();
  };

  const planAction = async (plan: RolloutPlan, kind: 'pause' | 'resume' | 'cancel') => {
    if (!orgSlug) return;
    setPlanBusy(true);
    try {
      const url = `/api/orgs/${orgSlug}/projects/${params.project}/flags/${params.flag}/rollout-plans/${plan.id}`;
      const next = await apiFetch<RolloutPlan>(kind === 'cancel' ? url : `${url}/${kind}`, {
        method: kind === 'cancel' ? 'DELETE' : 'POST',
      });
      setPlans((prev) => prev.map((p) => (p.id === next.id ? next : p)));
      toast(
        kind === 'pause'
          ? `Paused the rollout in ${plan.environment.name}`
          : kind === 'resume'
            ? `Resumed the rollout in ${plan.environment.name}`
            : `Cancelled the rest of the rollout in ${plan.environment.name}`,
      );
      // Resuming can publish a step that came due while paused.
      if (kind === 'resume') await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Couldn’t change the rollout. Try again.', 'bad');
      await loadPlans();
    } finally {
      setPlanBusy(false);
    }
  };

  if (!detail || !orgSlug) {
    return (
      <div className="mx-auto max-w-5xl space-y-5">
        <Skeleton className="h-8 w-64" />
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
          <div className="space-y-4">
            <Card className="p-5">
              <Skeleton className="h-24 w-full" />
            </Card>
            <Card className="p-5">
              <Skeleton className="h-32 w-full" />
            </Card>
          </div>
          <Card className="p-5">
            <Skeleton className="h-48 w-full" />
          </Card>
        </div>
      </div>
    );
  }

  const variations = detail.flag.variations;
  const envName = activeCfg?.env_name ?? envKey;
  const otherEnvs = detail.configs.filter((c) => c.env_key !== envKey);
  const copyLabel = otherEnvs.length === 1 ? `Copy to ${otherEnvs[0]!.env_name}…` : 'Copy setup…';
  const envSegments = hints?.segments[envKey] ?? [];
  const segmentsHref = `/app/projects/${params.project}/segments?env=${encodeURIComponent(envKey)}`;
  const summary = draft ? summarizeTargeting(draft, envName, variations) : '';
  const envPlans = plans.filter((p) => p.environment.key === envKey);
  const activePlan = envPlans.find(isActivePlan) ?? null;
  const pastPlans = envPlans.filter((p) => !isActivePlan(p));
  const planLockReason =
    lockReason ??
    (activeCfg?.requires_review && auth.role !== 'admin'
      ? `Changes in ${envName} need review, so only admins can plan rollouts there.`
      : null);
  const serveChanged =
    activeCfg !== undefined && stableStringify(defaultServe) !== stableStringify(activeCfg.default_serve);

  const switchEnvironment = (nextKey: string) => {
    if (nextKey === envKey) return;
    if (isDirty) {
      setPendingEnvKey(nextKey);
      return;
    }
    setEnvKey(nextKey);
    const found = detail.configs.find((c) => c.env_key === nextKey);
    if (found) hydrateEnv(found);
  };

  const scheduleButton = (size: 'sm' | 'md') => (
    <Button
      size={size}
      variant="secondary"
      disabled={!canEditEnv}
      title={lockReason ?? `Schedule a change in ${envName}`}
      onClick={() => setScheduleOpen(true)}
    >
      Schedule…
    </Button>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-fg-3">
            <Link href="/app" className="hover:text-fg">
              Flags
            </Link>
            <span>/</span>
            <span className="truncate font-mono font-medium text-fg">{detail.flag.key}</span>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(detail.flag.key);
                toast(`Copied "${detail.flag.key}"`);
              }}
              aria-label={`Copy flag key ${detail.flag.key}`}
              className="rounded-[var(--x-radius-sm)] p-1 text-fg-3 hover:bg-hover hover:text-fg"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-fg">{detail.flag.name}</h1>
          {detail.flag.description ? <p className="mt-0.5 text-sm text-fg-2">{detail.flag.description}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Environment"
            value={envKey}
            onChange={switchEnvironment}
            options={detail.configs.map((c) => ({
              value: c.env_key,
              label: c.is_protected ? `${c.env_name} (locked)` : c.env_name,
            }))}
          />
          {!isViewer && otherEnvs.length > 0 ? (
            <Button variant="secondary" onClick={() => setCopyOpen(true)}>
              {copyLabel}
            </Button>
          ) : null}
          {isViewer ? null : scheduleButton('md')}
          <Button
            variant={isDirty ? 'primary' : 'secondary'}
            disabled={!canEditEnv || saving || !isDirty}
            title={lockReason ?? (isDirty ? undefined : 'Nothing to publish yet')}
            onClick={() => void saveConfig()}
          >
            {saving ? 'Publishing…' : isDirty ? publishLabel : 'Published'}
          </Button>
        </div>
      </div>

      {lockReason ? (
        <p
          role="note"
          className="flex items-start gap-2 rounded-[var(--x-radius)] border border-line bg-surface px-3 py-2 text-sm text-fg-2"
        >
          <Lock className="mt-[3px] h-3.5 w-3.5 shrink-0 text-fg-3" aria-hidden="true" />
          <span>
            <span className="font-medium text-fg">{lockReason}</span> You can still try it on a user
            {isViewer ? '' : ' and copy its setup to another environment'}.
          </span>
        </p>
      ) : null}

      {needsReview && !isViewer && activeCfg ? <ReviewRequiredNotice envName={activeCfg.env_name} /> : null}
      {needsReview && orgSlug && activeCfg ? (
        <PendingRequestsForFlag
          key={`${activeCfg.env_key}:${reviewStamp}`}
          orgSlug={orgSlug}
          projectSlug={params.project}
          flagKey={detail.flag.key}
          envKey={activeCfg.env_key}
        />
      ) : null}

      <ScheduledList
        schedules={schedules}
        canCancel={(s) => {
          if (auth.role === 'admin') return true;
          if (auth.role !== 'member') return false;
          return !detail.configs.find((c) => c.env_key === s.envKey)?.is_protected;
        }}
        onCancel={(s) => void cancelScheduled(s)}
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
        <div className="min-w-0 space-y-5">
          {activePlan ? (
            <RolloutPlanCard
              plan={activePlan}
              canManage={canEditEnv}
              lockReason={lockReason}
              busy={planBusy}
              onPause={() => void planAction(activePlan, 'pause')}
              onResume={() => void planAction(activePlan, 'resume')}
              onCancel={() => setCancelPlanOpen(true)}
            />
          ) : null}

          {/* On/off + plain summary */}
          <Card className="p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-medium text-fg">Targeting</h2>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-fg-2">{enabled ? 'On' : 'Off'}</span>
                <Switch
                  checked={enabled}
                  disabled={!canEditEnv}
                  onCheckedChange={setEnabled}
                  label={`Targeting in ${envName}`}
                />
              </div>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-fg" aria-live="polite">
              {summary}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-fg-3">
              While targeting is off, every evaluation in {envName} returns the off variation.
            </p>
            <div className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
              <Field label="Off variation" htmlFor="flag-off-var">
                <Select
                  id="flag-off-var"
                  value={offVariation}
                  disabled={!canEditEnv}
                  onChange={(e) => setOffVariation(e.target.value)}
                >
                  {variations.map((v) => (
                    <option key={v.key} value={v.key}>
                      {v.key} ({JSON.stringify(v.value)})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Client-side SDK availability">
                <div className="flex min-h-8 items-center justify-between gap-3 py-1">
                  <span className="text-xs text-fg-2">
                    Send to client keys (<code className="font-mono text-fg">tgl_cli_</code>)
                  </span>
                  <Switch
                    checked={detail.flag.client_side_available}
                    disabled={auth.role === 'viewer'}
                    onCheckedChange={toggleClientAvailable}
                    label="Send this flag to client keys"
                  />
                </div>
              </Field>
            </div>
          </Card>

          {/* Individual Targets */}
          <Card className="p-5">
            <h2 className="text-base font-medium text-fg">Individual targets</h2>
            <p className="mt-0.5 text-xs text-fg-2">
              Users listed here always get that variation, before any rule is checked.
            </p>
            <div className="mt-3 space-y-3">
              {variations.map((v) => (
                <Field key={v.key} label={`Always serve “${v.key}” to`} htmlFor={`target-${v.key}`}>
                  <ChipInput
                    id={`target-${v.key}`}
                    label={`User keys that always get ${v.key}`}
                    mono
                    placeholder="Type a user key and press Enter"
                    disabled={!canEditEnv}
                    values={targets[v.key] ?? []}
                    onChange={(next) => setTargets((prev) => ({ ...prev, [v.key]: next }))}
                  />
                </Field>
              ))}
            </div>
          </Card>

          {/* Targeting Rules */}
          <Card className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-medium text-fg">Rules</h2>
                <p className="text-xs text-fg-2">
                  Checked from top to bottom. The first rule whose conditions all match decides what the user gets.
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={!canEditEnv}
                onClick={() =>
                  setRules((prev) => [
                    ...prev,
                    {
                      id: `rule_${Date.now().toString(36)}`,
                      clauses: [{ attribute: '', operator: 'eq', values: [] }],
                      serve: { kind: 'variation', variation: variations[0]!.key },
                    },
                  ])
                }
              >
                Add rule
              </Button>
            </div>

            <div className="mt-4">
              {rules.length === 0 ? (
                <p className="rounded-[var(--x-radius)] border border-dashed border-line p-4 text-center text-xs text-fg-3">
                  No rules yet. Everyone not listed above gets the “everyone else” setting below.
                </p>
              ) : (
                <RulesEditor
                  rules={rules}
                  onChange={setRules}
                  variations={variations}
                  disabled={!canEditEnv}
                  attributes={hints?.attributes ?? []}
                  segments={envSegments}
                  envName={envName}
                  segmentsHref={segmentsHref}
                />
              )}
            </div>
          </Card>

          {/* Default Fallthrough */}
          <Card className="p-5">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-medium text-fg">Everyone else</h2>
                <p className="text-xs text-fg-2">Served while targeting is on and no target or rule matches.</p>
              </div>
              {!isViewer && !activePlan && variations.length >= 2 ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={planLockReason !== null}
                  title={planLockReason ?? `Ramp up everyone else in ${envName} on a schedule`}
                  onClick={() => setPlanOpen(true)}
                >
                  Plan a gradual rollout…
                </Button>
              ) : null}
            </div>
            {activePlan ? (
              <p role="note" className="mb-3 rounded-[var(--x-radius)] border border-line bg-surface px-3 py-2 text-xs text-fg-2">
                {serveChanged && activePlan.status === 'running'
                  ? 'Publishing this change pauses the gradual rollout above.'
                  : activePlan.status === 'running'
                    ? 'The gradual rollout above sets this on schedule. Changing it by hand pauses the plan.'
                    : 'The gradual rollout above is paused. Resuming it replaces this setting at the next step.'}
              </p>
            ) : null}
            <ServeEditor
              label="Serve"
              idPrefix="default"
              value={defaultServe}
              variations={variations}
              disabled={!canEditEnv}
              onChange={setDefaultServe}
            />
            <PastRollouts plans={pastPlans} />
          </Card>

          {/* Prerequisites */}
          <Card className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-medium text-fg">Prerequisites</h2>
                <p className="text-xs text-fg-2">Require another flag in this project to resolve to a variation.</p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={!canEditEnv}
                onClick={() => setPrerequisites((prev) => [...prev, { flagKey: '', variation: 'on' }])}
              >
                Add prerequisite
              </Button>
            </div>
            {prerequisites.length > 0 ? (
              <div className="mt-3 space-y-2">
                {prerequisites.map((p, idx) => (
                  <div key={idx} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                    <Input
                      aria-label={`Prerequisite ${idx + 1}: flag key`}
                      placeholder="parent flag key"
                      disabled={!canEditEnv}
                      value={p.flagKey}
                      onChange={(e) => {
                        const next = [...prerequisites];
                        next[idx] = { ...p, flagKey: e.target.value };
                        setPrerequisites(next);
                      }}
                    />
                    <Input
                      aria-label={`Prerequisite ${idx + 1}: required variation`}
                      placeholder="required variation (e.g. on)"
                      disabled={!canEditEnv}
                      value={p.variation}
                      onChange={(e) => {
                        const next = [...prerequisites];
                        next[idx] = { ...p, variation: e.target.value };
                        setPrerequisites(next);
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!canEditEnv}
                      onClick={() => setPrerequisites((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </Card>
        </div>

        {/* Right: Live Evaluation Debugger */}
        <div className="min-w-0 space-y-4 lg:sticky lg:top-6 lg:self-start">
          <Card className="p-5">
            <h2 className="text-base font-medium text-fg">Try it on a user</h2>
            <p className="mt-0.5 text-xs text-fg-2">
              {isDirty
                ? `Shows what ${envName} would serve once you publish your edits.`
                : `Shows what ${envName} serves this user right now.`}
            </p>
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void runDebugger();
              }}
            >
              <Field label="User key" htmlFor="dbg-key" hint="The key your code passes, usually a user ID.">
                <Input id="dbg-key" className="font-mono" value={evalKey} onChange={(e) => setEvalKey(e.target.value)} />
              </Field>
              <Field label="Attributes (JSON)" htmlFor="dbg-attrs">
                <Textarea
                  id="dbg-attrs"
                  className="min-h-32 font-mono text-xs"
                  value={evalAttrsJson}
                  onChange={(e) => setEvalAttrsJson(e.target.value)}
                />
              </Field>
              <Button type="submit" variant="secondary" className="w-full" disabled={evaluating}>
                {evaluating ? 'Evaluating…' : isDirty ? 'Evaluate with my edits' : `Evaluate in ${envName}`}
              </Button>
            </form>

            {evalResult ? (
              <div className="mt-4 space-y-2 rounded-[var(--x-radius)] border border-line bg-surface p-3.5 font-mono text-xs" aria-live="polite">
                <p className="font-sans text-sm text-fg">
                  {REASON_TEXT[evalResult.result.reason] ?? evalResult.result.reason}
                  {evalResult.draft ? <span className="text-fg-3"> Includes unsaved edits.</span> : null}
                </p>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-fg-3">Value</span>
                  <span className="truncate font-semibold text-fg">{JSON.stringify(evalResult.result.value)}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-fg-3">Variation</span>
                  <span className="text-fg">{evalResult.result.variation ?? '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-fg-3">Reason</span>
                  <Badge
                    tone={evalResult.result.reason === 'OFF' || evalResult.result.reason === 'PREREQUISITE_FAILED' ? 'bad' : undefined}
                    outline={!(evalResult.result.reason === 'OFF' || evalResult.result.reason === 'PREREQUISITE_FAILED')}
                  >
                    {evalResult.result.reason}
                  </Badge>
                </div>
                {evalResult.result.ruleId ? (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-fg-3">Matched rule</span>
                    <span className="truncate font-sans text-fg">
                      {(() => {
                        const idx = rules.findIndex((r) => r.id === evalResult.result.ruleId);
                        return idx >= 0 ? ruleName(rules[idx]!, idx) : 'A rule that was since removed';
                      })()}
                    </span>
                  </div>
                ) : null}
                {evalResult.result.bucket !== undefined ? (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-fg-3">Bucket</span>
                    <span className="text-fg">{evalResult.result.bucket} / 99,999</span>
                  </div>
                ) : null}
                <div className="flex items-center justify-between border-t border-line pt-2 text-2xs text-fg-3">
                  <span>Ruleset version</span>
                  <span>v{evalResult.rulesetVersion}</span>
                </div>
              </div>
            ) : null}
          </Card>

          {orgSlug && activeCfg ? (
            <UsageCard
              orgSlug={orgSlug}
              projectSlug={params.project}
              flagKey={detail.flag.key}
              envKey={activeCfg.env_key}
              envName={activeCfg.env_name}
            />
          ) : null}

          {(() => {
            const fallback = variations[variations.length - 1]?.value ?? false;
            const snippets = codeSnippets(detail.flag.key, detail.flag.value_type, fallback, detail.flag.client_side_available);
            const blocks = [
              { id: 'server', label: 'Server', code: snippets.server },
              ...(snippets.react ? [{ id: 'react', label: 'React', code: snippets.react }] : []),
            ];
            return (
              <Card className="p-5">
                <h2 className="text-sm font-medium text-fg">Use it in code</h2>
                <p className="mt-0.5 text-xs text-fg-2">
                  The second argument is what your code gets if Toggle can’t answer.
                  {snippets.react ? null : ' Browser keys can’t read this flag; turn on client-side availability to use it in React.'}
                </p>
                <div className="mt-3 space-y-2">
                  {blocks.map((b) => (
                    <div key={b.id} className="group relative rounded-[var(--x-radius)] bg-code-bg px-3 py-2.5 ring-1 ring-code-line">
                      <div className="mb-1 text-2xs text-code-muted">{b.label}</div>
                      <code className="block pr-8 font-mono text-xs whitespace-pre-wrap text-code-fg [overflow-wrap:anywhere]">{b.code}</code>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(b.code);
                          setCopiedSnippet(b.id);
                          toast(`${b.label} snippet copied`);
                          setTimeout(() => setCopiedSnippet((c) => (c === b.id ? null : c)), 1600);
                        }}
                        aria-label={`Copy ${b.label} snippet`}
                        className="absolute top-2 right-2 rounded-[var(--x-radius-sm)] p-1.5 text-code-muted hover:bg-code-line hover:text-code-fg"
                      >
                        {copiedSnippet === b.id ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              </Card>
            );
          })()}

          <Card className="p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-medium text-fg">Recent changes</h2>
              <Link href="/app/audit" className="text-xs text-fg-2 hover:text-fg">
                Full audit log
              </Link>
            </div>
            {history === null ? (
              <div className="mt-3 space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ) : history.length === 0 ? (
              <p className="mt-2 text-xs text-fg-2">No changes recorded yet.</p>
            ) : (
              <ol className="mt-3 space-y-2.5">
                {history.map((ev) => (
                  <li key={ev.id} className="text-xs">
                    <div className="text-fg [overflow-wrap:anywhere]">{ev.summary}</div>
                    <div className="text-fg-3">
                      {ev.actor_id?.startsWith('system:scheduler')
                        ? `Scheduled by ${(ev.actor_email || 'a teammate').split('@')[0]}`
                        : ev.actor_id === 'system:rollout-plan'
                          ? `Rollout planned by ${(ev.actor_email || 'a teammate').split('@')[0]}`
                          : (ev.actor_email || 'Someone').split('@')[0]}{' '}
                      · {timeAgo(ev.created_at)}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <Card className="p-5">
            <h2 className="text-sm font-medium text-fg">Variations</h2>
            <div className="mt-3 space-y-2">
              {variations.map((v) => (
                <div key={v.key} className="flex items-center justify-between gap-3 rounded-[var(--x-radius)] bg-surface px-3 py-2 text-xs">
                  <span className="font-mono font-medium text-fg">{v.key}</span>
                  <span className="truncate font-mono text-fg-2">{JSON.stringify(v.value)}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>

      {auth.role === 'admin' ? (
        <section className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
          <div>
            <h2 className="text-sm font-medium text-fg">Archive this flag</h2>
            <p className="text-xs text-fg-2">Archived flags stop being served to SDKs in every environment.</p>
          </div>
          <Button variant="danger" size="sm" onClick={() => setArchiveOpen(true)}>
            Archive flag
          </Button>
        </section>
      ) : null}

      {isDirty && canEditEnv ? (
        <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-[var(--x-radius-lg)] border border-line-strong bg-raised px-4 py-3 shadow-[var(--x-shadow-pop)]">
          <div className="text-sm font-medium text-fg">
            Unsaved changes in <span className="font-mono">{envName}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onClick={() => {
                if (activeCfg) hydrateEnv(activeCfg);
              }}
            >
              Discard
            </Button>
            {scheduleButton('sm')}
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void saveConfig()}>
              <span>{saving ? 'Publishing…' : publishLabel}</span>
              <Kbd>⌘S</Kbd>
            </Button>
          </div>
        </div>
      ) : null}

      <Dialog
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        title={`Archive "${detail.flag.key}"?`}
        description="Archiving removes this flag from future SDK rulesets across all environments. Code defaults will apply."
        footer={
          <>
            <Button variant="ghost" onClick={() => setArchiveOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setArchiveOpen(false);
                void archiveFlag();
              }}
            >
              Archive flag
            </Button>
          </>
        }
      />

      <Dialog
        open={pendingEnvKey !== null}
        onClose={() => setPendingEnvKey(null)}
        title={`Discard unsaved changes in ${activeCfg?.env_name ?? 'current environment'}?`}
        description="You edited rules in this environment without saving & publishing."
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingEnvKey(null)}>
              Stay here
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (pendingEnvKey) {
                  setEnvKey(pendingEnvKey);
                  const found = detail.configs.find((c) => c.env_key === pendingEnvKey);
                  if (found) hydrateEnv(found);
                }
                setPendingEnvKey(null);
              }}
            >
              Discard &amp; switch
            </Button>
          </>
        }
      />

      {activeCfg && draft && orgSlug ? (
        <SubmitForReviewDialog
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          orgSlug={orgSlug}
          projectSlug={params.project}
          flagKey={detail.flag.key}
          envKey={activeCfg.env_key}
          envName={activeCfg.env_name}
          change={draft}
          onSubmitted={() => {
            setReviewOpen(false);
            toast(`Sent for review. It goes live in ${activeCfg.env_name} once a teammate approves it.`);
            hydrateEnv(activeCfg);
            setReviewStamp((n) => n + 1);
          }}
        />
      ) : null}

      {activeCfg ? (
        <CopyDialog
          open={copyOpen}
          onClose={() => setCopyOpen(false)}
          orgSlug={orgSlug}
          project={params.project}
          flagKey={detail.flag.key}
          from={{ key: activeCfg.env_key, name: activeCfg.env_name, isProtected: activeCfg.is_protected }}
          envs={detail.configs.map((c) => ({ key: c.env_key, name: c.env_name, isProtected: c.is_protected }))}
          hasUnsavedEdits={isDirty}
          onCopied={(toName) => {
            setCopyOpen(false);
            toast(`Copied the setup to ${toName} and published it`);
            void load();
            void loadHints();
          }}
        />
      ) : null}

      {activeCfg ? (
        <RolloutPlanDialog
          open={planOpen}
          onClose={() => setPlanOpen(false)}
          orgSlug={orgSlug}
          project={params.project}
          flagKey={detail.flag.key}
          valueType={detail.flag.value_type}
          variations={variations}
          envKey={activeCfg.env_key}
          envName={activeCfg.env_name}
          isProtected={activeCfg.is_protected}
          enabled={activeCfg.enabled}
          offVariation={activeCfg.off_variation}
          currentServe={activeCfg.default_serve}
          onPlanned={(plan) => {
            setPlanOpen(false);
            setPlans((prev) => [plan, ...prev.filter((p) => p.id !== plan.id)]);
            const first = plan.steps[0];
            toast(
              first?.status === 'applied'
                ? `Rollout started: ${first.percentage}% of everyone else in ${plan.environment.name} get ${plan.variation}`
                : `Rollout planned in ${plan.environment.name}`,
            );
            void load();
          }}
        />
      ) : null}

      <Dialog
        open={cancelPlanOpen}
        onClose={() => setCancelPlanOpen(false)}
        title="Cancel the rest of this rollout?"
        description={
          activePlan
            ? `${
                activePlan.currentPercentage === null
                  ? `Nothing in ${activePlan.environment.name} has changed yet, and nothing will.`
                  : `Everyone else in ${activePlan.environment.name} keeps getting ${activePlan.variation} for ${activePlan.currentPercentage}%.`
              } ${(() => {
                const left = activePlan.steps.filter((s) => s.status === 'pending').length;
                return left === 1 ? 'The last step won’t run.' : `The remaining ${left} steps won’t run.`;
              })()}`
            : undefined
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setCancelPlanOpen(false)}>
              Keep rollout
            </Button>
            <Button
              variant="danger"
              disabled={planBusy}
              onClick={() => {
                setCancelPlanOpen(false);
                if (activePlan) void planAction(activePlan, 'cancel');
              }}
            >
              Cancel rollout
            </Button>
          </>
        }
      />

      <ScheduleDialog
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        orgSlug={orgSlug}
        project={params.project}
        flagKey={detail.flag.key}
        envKey={envKey}
        envName={envName}
        enabled={activeCfg?.enabled ?? false}
        draft={isDirty ? draft : null}
        canRollout={variations.length >= 2}
        rolloutTarget={variations[0]?.key ?? ''}
        onScheduled={(item, usedDraft) => {
          setScheduleOpen(false);
          setSchedules((prev) => [...prev, item].sort((a, b) => a.runAt - b.runAt));
          if (usedDraft && activeCfg) hydrateEnv(activeCfg);
          toast(usedDraft ? `Scheduled. Your edits are set aside and publish then.` : `Scheduled: ${item.summary.toLowerCase()} in ${item.envName}`);
        }}
      />
    </div>
  );
}
