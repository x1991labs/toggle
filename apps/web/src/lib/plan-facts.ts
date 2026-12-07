/**
 * Plan numbers as words, for marketing copy and structured data. Everything here
 * is derived from the plan definitions in server/entitlements.ts so prices and
 * limits are written down in exactly one place.
 */
import { getPlanDefinitions, type PlanDefinition, type PlanId } from '@/server/entitlements';

/** `0` -> `$0`, `999` -> `$9.99`, `200` -> `$2`. */
export function formatUsd(cents: number): string {
  if (cents % 100 === 0) return `$${cents / 100}`;
  return `$${(cents / 100).toFixed(2)}`;
}

/** Decimal price for schema.org offers: `999` -> `9.99`, `0` -> `0.00`. */
export function offerPrice(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** `100000` -> `100,000`, `1000000` -> `1 million`, `5000000` -> `5 million`. */
export function formatCount(n: number): string {
  if (n >= 1_000_000 && n % 1_000_000 === 0) return `${n / 1_000_000} million`;
  return n.toLocaleString('en-US');
}

export interface PlanFacts {
  plans: Record<PlanId, PlanDefinition>;
  free: PlanDefinition;
  pro: PlanDefinition;
  team: PlanDefinition;
  /** One sentence on the price of each plan. */
  priceSentence: string;
  /** The same without the Team overage rate, short enough for a meta description. */
  shortPriceSentence: string;
  /** What the free plan includes, in words. */
  freePlanLimits: string;
  /** Audit log retention per plan, in words. */
  auditRetention: string;
}

function evaluations(plan: PlanDefinition): string {
  const n = plan.limits.monthlyEvaluations;
  return n === null ? 'unlimited evaluations' : `${formatCount(n)} evaluations a month`;
}

export function planFacts(): PlanFacts {
  const plans = getPlanDefinitions();
  const { free, pro, team } = plans;
  const teamExtra = team.overage
    ? `, with ${formatCount(team.overage.includedEvaluations)} evaluations included, then ${formatUsd(team.overage.centsPerMillion)} per extra million`
    : '';
  const freeAndPro =
    `${free.name} is ${formatUsd(free.priceMonthlyCents)} for ${evaluations(free)}. ` +
    `${pro.name} is ${formatUsd(pro.priceMonthlyCents)} a month. `;
  const priceSentence = `${freeAndPro}${team.name} is ${formatUsd(team.priceMonthlyCents)} per seat a month${teamExtra}.`;
  const shortPriceSentence =
    `Feature flags: ${freeAndPro}${team.name} is ${formatUsd(team.priceMonthlyCents)} per seat a month` +
    (team.overage ? ` with ${formatCount(team.overage.includedEvaluations)} evaluations included.` : '.');

  const l = free.limits;
  const parts = [
    l.projects === null ? 'unlimited projects' : `${l.projects} project${l.projects === 1 ? '' : 's'}`,
    l.environmentsPerProject === null ? null : `${l.environmentsPerProject} environments`,
    l.activeFlags === null ? 'unlimited flags' : `up to ${l.activeFlags} flags`,
    evaluations(free),
  ].filter(Boolean);
  const freePlanLimits = parts.join(', ');

  const days = (p: PlanDefinition) => (p.limits.auditRetentionDays === null ? 'no limit' : `${p.limits.auditRetentionDays} days`);
  const auditRetention = `${days(free)} on ${free.name}, ${days(pro)} on ${pro.name}, ${days(team)} on ${team.name}`;

  return { plans, free, pro, team, priceSentence, shortPriceSentence, freePlanLimits, auditRetention };
}
