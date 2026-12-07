import { config } from './env.ts';
import { HttpError } from './errors.ts';

export type PlanId = 'free' | 'pro' | 'team';
export type Role = 'admin' | 'member' | 'viewer';

export type Capability =
  | 'segments'
  | 'protected_environments'
  | 'team_members'
  | 'custom_roles'
  | 'prod_notifications'
  | 'change_approvals';

export interface PlanDefinition {
  id: PlanId;
  name: string;
  priceMonthlyCents: number;
  perSeat: boolean;
  proposed?: boolean;
  limits: {
    projects: number | null;
    environmentsPerProject: number | null;
    activeFlags: number | null;
    monthlyEvaluations: number | null;
    auditRetentionDays: number | null;
  };
  capabilities: Record<Capability, boolean>;
  /**
   * Usage billing: evaluations above `includedEvaluations` in a billing period cost
   * `centsPerMillion` per million. Null: the evaluation limit is soft and nothing extra is billed.
   */
  overage: { includedEvaluations: number; centsPerMillion: number } | null;
}

export function getPlanDefinitions(): Record<PlanId, PlanDefinition> {
  return {
    free: {
      id: 'free',
      name: 'Free',
      priceMonthlyCents: 0,
      perSeat: false,
      limits: { ...config.quotas.free },
      overage: null,
      capabilities: {
        segments: true,
        protected_environments: false,
        team_members: false,
        custom_roles: false,
        prod_notifications: false,
        change_approvals: false,
      },
    },
    pro: {
      id: 'pro',
      name: 'Pro',
      priceMonthlyCents: 999,
      perSeat: false,
      limits: { ...config.quotas.pro },
      overage: null,
      capabilities: {
        segments: true,
        protected_environments: true,
        team_members: false,
        custom_roles: false,
        prod_notifications: true,
        change_approvals: false,
      },
    },
    team: {
      id: 'team',
      name: 'Team',
      priceMonthlyCents: 1999,
      perSeat: true,
      limits: { ...config.quotas.team },
      overage:
        config.quotas.team.monthlyEvaluations === null
          ? null
          : { includedEvaluations: config.quotas.team.monthlyEvaluations, centsPerMillion: config.quotas.teamOverageCentsPerMillion },
      capabilities: {
        segments: true,
        protected_environments: true,
        team_members: true,
        custom_roles: true,
        prod_notifications: true,
        change_approvals: true,
      },
    },
  };
}

const TEAM_ONLY: ReadonlySet<Capability> = new Set(['team_members', 'custom_roles', 'change_approvals']);

export function normalizePlan(raw: string | null | undefined): PlanId {
  if (raw === 'pro' || raw === 'team') return raw;
  return 'free';
}

export function getPlan(plan: string | null | undefined): PlanDefinition {
  return getPlanDefinitions()[normalizePlan(plan)];
}

export function hasCapability(plan: string | null | undefined, capability: Capability): boolean {
  return getPlan(plan).capabilities[capability];
}

export function requireCapability(plan: string | null | undefined, capability: Capability, message?: string): void {
  if (!hasCapability(plan, capability)) {
    throw new HttpError(
      403,
      'plan_upgrade_required',
      message ?? `This capability (${capability}) requires an upgraded Toggle plan`,
      { capability, requiredPlan: TEAM_ONLY.has(capability) ? 'team' : 'pro' },
    );
  }
}

export function defaultRoleFor(providerRole: string | null | undefined): Role {
  if (!providerRole) return 'member';
  const normalized = providerRole.toLowerCase();
  if (normalized === 'org:admin' || normalized === 'admin') return 'admin';
  if (normalized === 'org:viewer' || normalized === 'viewer') return 'viewer';
  return 'member';
}
