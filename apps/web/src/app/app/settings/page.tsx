'use client';

import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, Select, Skeleton, useToast } from '@x1991/ui';
import { apiFetch, apiGet, peekApi } from '@/lib/client-api';
import { Q } from '@/lib/workspace-queries';
import { useWorkspace } from '../workspace-shell';
import { ApiTokensSection } from './api-tokens';

interface BillingOverview {
  status: { provider: 'stripe' | 'local' | 'none'; configured: boolean; reason: string | null };
  plans: Array<{
    id: 'free' | 'pro' | 'team';
    name: string;
    priceMonthlyCents: number;
    perSeat: boolean;
    proposed?: boolean;
    limits: { monthlyEvaluations: number | null; projects: number | null; activeFlags: number | null };
    overage: { includedEvaluations: number; centsPerMillion: number } | null;
  }>;
  subscription: {
    plan: 'free' | 'pro' | 'team';
    status: string;
    seats: number;
  };
  memberCount: number;
}

interface UsageSummary {
  month: string;
  evaluations: number;
  limit: number | null;
  softExceeded: boolean;
  byFlag: Array<{ flag_key: string; eval_count: number }>;
  /** Plans that bill evaluations above an allowance: this billing period so far. */
  billing: {
    periodStart: number;
    periodEnd: number;
    evaluations: number;
    includedEvaluations: number;
    overageEvaluations: number;
    centsPerMillion: number;
    overageCents: number;
  } | null;
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const shortDate = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

interface MemberItem {
  userId: string;
  email: string;
  name: string;
  providerRole: string;
  overrideRole: string | null;
  effectiveRole: 'admin' | 'member' | 'viewer';
}

export default function SettingsPage() {
  const { auth, reloadProjects } = useWorkspace();
  const toast = useToast();

  const org = auth.org?.slug;
  const [billing, setBilling] = useState<BillingOverview | null>(() => (org ? (peekApi<BillingOverview>(Q.billing(org)) ?? null) : null));
  const [usage, setUsage] = useState<UsageSummary | null>(() => (org ? (peekApi<UsageSummary>(Q.usage(org)) ?? null) : null));
  const [members, setMembers] = useState<MemberItem[]>(
    () => (org ? peekApi<{ members: MemberItem[] }>(Q.members(org))?.members : undefined) ?? [],
  );
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [openingPortal, setOpeningPortal] = useState(false);

  const orgSlug = auth.org?.slug;

  const load = useCallback(async () => {
    if (!orgSlug) return;
    const [b, u, m] = await Promise.all([
      apiGet<BillingOverview>(Q.billing(orgSlug)),
      apiGet<UsageSummary>(Q.usage(orgSlug)),
      apiGet<{ members: MemberItem[] }>(Q.members(orgSlug)),
    ]);
    setBilling(b);
    setUsage(u);
    setMembers(m.members);
  }, [orgSlug]);

  useEffect(() => {
    void load().catch((e) => toast(e instanceof Error ? e.message : 'Failed to load settings', 'bad'));
  }, [load, toast]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const billingParam = params.get('billing');
    if (billingParam === 'success') {
      toast('Subscription checkout completed. Your plan will reflect momentarily.');
    } else if (billingParam === 'cancelled') {
      toast('Checkout cancelled. No changes were made.');
    }
    if (billingParam) {
      params.delete('billing');
      const next = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${next ? `?${next}` : ''}`);
    }
  }, [toast]);

  const switchPlan = async (planId: 'free' | 'pro' | 'team') => {
    if (!orgSlug) return;
    setBusyPlan(planId);
    try {
      const res = await apiFetch<{ mode: string; url: string }>(`/api/orgs/${orgSlug}/billing/checkout`, {
        method: 'POST',
        body: JSON.stringify({ plan: planId }),
      });
      if (res.mode === 'stripe') {
        window.location.href = res.url;
        return;
      }
      toast(`Workspace switched to ${planId}`);
      await reloadProjects();
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Plan update failed', 'bad');
    } finally {
      setBusyPlan(null);
    }
  };

  const openBillingPortal = async () => {
    if (!orgSlug) return;
    setOpeningPortal(true);
    try {
      const res = await apiFetch<{ mode: string; url: string }>(`/api/orgs/${orgSlug}/billing/portal`, {
        method: 'POST',
      });
      if (res.mode === 'stripe') {
        window.location.href = res.url;
        return;
      }
      toast('Customer portal is only used with Stripe billing.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not open billing portal', 'bad');
    } finally {
      setOpeningPortal(false);
    }
  };

  const changeMemberRole = async (userId: string, role: string) => {
    if (!orgSlug) return;
    try {
      await apiFetch(`/api/orgs/${orgSlug}/members/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: role === '' ? null : role }),
      });
      toast('Member role updated');
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Role update failed', 'bad');
    }
  };

  const metered = usage?.billing ?? null;
  const pct = metered
    ? Math.min(100, Math.round((metered.evaluations / Math.max(1, metered.includedEvaluations)) * 100))
    : usage && usage.limit
      ? Math.min(100, Math.round((usage.evaluations / usage.limit) * 100))
      : 0;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-fg">Settings</h1>
        <p className="text-sm text-fg-2">Evaluations this month, your plan, who is in the workspace, and API tokens.</p>
      </div>

      {!usage || !billing ? (
        <div className="space-y-4">
          <Card className="p-5">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="mt-3 h-2 w-full" />
          </Card>
          <div className="grid gap-4 md:grid-cols-3">
            <Card className="p-5">
              <Skeleton className="h-28 w-full" />
            </Card>
            <Card className="p-5">
              <Skeleton className="h-28 w-full" />
            </Card>
            <Card className="p-5">
              <Skeleton className="h-28 w-full" />
            </Card>
          </div>
        </div>
      ) : (
        <>
          {/* Monthly Evaluations */}
          <Card className="p-5">
            {metered ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-medium text-fg">Evaluations since {shortDate(metered.periodStart)}</h2>
                <div className="text-sm font-medium text-fg tabular">
                  {metered.evaluations.toLocaleString()} / {metered.includedEvaluations.toLocaleString()} included
                </div>
              </div>
            ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-medium text-fg">
                Evaluations in{' '}
                {/^\d{4}-\d{2}$/.test(usage.month)
                  ? new Date(`${usage.month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
                  : usage.month}
              </h2>
              <div className="text-sm font-medium text-fg tabular">
                {usage.evaluations.toLocaleString()} / {usage.limit ? usage.limit.toLocaleString() : 'Unlimited'}
              </div>
            </div>
            )}
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-sunken">
              <div
                className={`h-full transition-all ${usage.softExceeded ? 'bg-bad' : 'bg-fg'}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            {metered ? (
              <p className="mt-2 text-xs text-fg-2">
                {metered.overageEvaluations > 0
                  ? `${metered.overageEvaluations.toLocaleString()} evaluations over the allowance so far: about ${money(metered.overageCents)} on top of seats, at ${money(metered.centsPerMillion)} per extra million.`
                  : `Evaluations above ${metered.includedEvaluations.toLocaleString()} cost ${money(metered.centsPerMillion)} per extra million.`}{' '}
                This billing period ends {shortDate(metered.periodEnd)}.
              </p>
            ) : null}
            {usage.byFlag.length > 0 ? (
              <div className="mt-4 grid gap-2 sm:grid-cols-3">
                {usage.byFlag.slice(0, 6).map((item) => (
                  <div key={item.flag_key} className="flex justify-between gap-3 rounded-[var(--x-radius-sm)] bg-surface px-2.5 py-1.5 text-xs">
                    <span className="truncate font-mono text-fg">{item.flag_key}</span>
                    <span className="text-fg-2 tabular">{item.eval_count.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </Card>

          {/* Plans */}
          <div className="space-y-3">
            {billing.status.provider === 'stripe' && !billing.status.configured ? (
              <p className="rounded-[var(--x-radius)] border border-line bg-surface px-3.5 py-2.5 text-xs text-fg-2">
                Stripe billing awaits <code className="font-mono">STRIPE_SECRET_KEY</code> on this Worker.
              </p>
            ) : null}
            {billing.status.provider === 'stripe' && billing.status.configured && billing.subscription.plan !== 'free' && auth.role === 'admin' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--x-radius)] border border-line bg-surface px-4 py-3">
                <div className="text-xs text-fg-2">
                  Managed via Stripe ({billing.subscription.status}).
                </div>
                <Button size="sm" variant="secondary" disabled={openingPortal} onClick={openBillingPortal}>
                  {openingPortal ? 'Opening portal…' : 'Manage billing'}
                </Button>
              </div>
            ) : null}
            <div className="grid gap-4 md:grid-cols-3">
              {billing.plans.map((p) => {
                const current = billing.subscription.plan === p.id;
                const isPro = p.id === 'pro';
                return (
                  <Card
                    key={p.id}
                    className="flex flex-col justify-between"
                  >
                    <div>
                      <div className="p-5">
                        <div className="flex items-center justify-between">
                          <h3 className="text-md font-semibold text-fg">{p.name}</h3>
                          {current ? <Badge outline>Current plan</Badge> : null}
                        </div>
                        <p className="mt-2 flex flex-wrap items-baseline gap-x-1 text-2xl font-semibold tracking-tight text-fg tabular">
                          <span>${(p.priceMonthlyCents / 100).toFixed(p.priceMonthlyCents === 0 ? 0 : 2)}</span>
                          {p.priceMonthlyCents === 0 ? null : (
                            <span className="text-xs font-normal text-fg-3">
                              {p.perSeat ? '/seat/mo' : '/mo'}
                            </span>
                          )}
                        </p>
                        <p className="mt-2 text-xs text-fg-2">
                          {p.overage
                            ? `${p.overage.includedEvaluations.toLocaleString()} evaluations a month included, then ${money(p.overage.centsPerMillion)} per extra million`
                            : `${p.limits.monthlyEvaluations?.toLocaleString() ?? 'Unlimited'} evaluations a month`}{' '}
                          · {p.limits.activeFlags ?? 'Unlimited'} flags
                        </p>
                      </div>
                    </div>
                    <div className="px-5 pb-5">
                      <Button
                        variant={!current && isPro ? 'primary' : 'secondary'}
                        size="sm"
                        className="w-full"
                        disabled={current || auth.role !== 'admin' || busyPlan !== null || !billing.status.configured}
                        onClick={() => switchPlan(p.id)}
                      >
                        {current ? 'Current plan' : busyPlan === p.id ? 'Switching…' : `Switch to ${p.name}`}
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          </div>

          {/* Members */}
          <Card className="overflow-hidden">
            <div className="border-b border-line px-4 py-3">
              <h2 className="text-base font-medium text-fg">Workspace members</h2>
              {billing.subscription.plan !== 'team' ? (
                <p className="text-xs text-fg-2">Per-member role overrides come with the Team plan.</p>
              ) : null}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-line bg-surface text-2xs font-medium text-fg-3">
                    <th className="px-4 py-2">Member</th>
                    <th className="px-4 py-2">{auth.mode === 'clerk' ? 'Clerk role' : 'Base role'}</th>
                    <th className="px-4 py-2">Toggle role</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.userId} className="border-b border-line last:border-b-0">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-fg">{m.name || m.email}</div>
                        <div className="text-xs text-fg-3">{m.email}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-fg-2">{m.providerRole}</td>
                      <td className="px-4 py-2.5">
                        <Select
                          className="w-36"
                          disabled={auth.role !== 'admin' || billing.subscription.plan !== 'team'}
                          value={m.overrideRole ?? ''}
                          onChange={(e) => changeMemberRole(m.userId, e.target.value)}
                        >
                          <option value="">Default ({m.effectiveRole})</option>
                          <option value="admin">Admin</option>
                          <option value="member">Member</option>
                          <option value="viewer">Viewer</option>
                        </Select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      {orgSlug ? <ApiTokensSection org={orgSlug} role={auth.role} userId={auth.user.id} /> : null}
    </div>
  );
}
