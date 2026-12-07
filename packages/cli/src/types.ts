/** Response shapes of the Toggle management API, as far as the CLI relies on them. */

export type ValueType = 'boolean' | 'string' | 'number' | 'json';

export interface Variation {
  key: string;
  value: unknown;
  name?: string;
  description?: string;
}

export type ServeSpec =
  | { kind: 'variation'; variation: string }
  | { kind: 'rollout'; bucketBy?: string; weights: Array<{ variation: string; weight: number }> };

export interface FlagConfig {
  flag_id: string;
  environment_id: string;
  env_key?: string;
  env_name?: string;
  is_protected?: boolean;
  enabled: boolean;
  off_variation: string;
  default_serve: ServeSpec;
  targets: Record<string, string[]>;
  rules: unknown[];
  prerequisites: Array<{ flagKey: string; variation: string }>;
  version: number;
  updated_at: number;
}

export interface Flag {
  id: string;
  key: string;
  name: string;
  description: string;
  value_type: ValueType;
  variations: Variation[];
  client_side_available: boolean;
  tags: string[];
  temporary: boolean;
  created_at: number;
  updated_at: number;
  archived_at?: number | null;
  config?: FlagConfig | null;
}

export interface FlagDetail {
  flag: Flag;
  configs: FlagConfig[];
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  description: string;
  flag_count?: number;
  env_count?: number;
}

export interface Environment {
  id: string;
  key: string;
  name: string;
  is_protected: boolean;
  ruleset_version?: number;
}

export interface AuditEvent {
  id: string;
  actor_email: string;
  action: string;
  resource_type: string;
  resource_id: string;
  environment_id: string | null;
  summary: string;
  created_at: number;
}

export interface Whoami {
  kind: string;
  org: { slug: string; name: string };
  role: string;
  user?: { id?: string; email?: string; name?: string | null } | null;
  tokenName?: string | null;
}

export interface VerifyResult {
  ok: boolean;
  projectKey: string;
  environmentKey: string;
  keyKind: 'server' | 'client';
  rulesetVersion: number;
  flagCount: number;
  flags: Array<{ key: string; valueType: ValueType; enabled: boolean; clientSideAvailable: boolean; version: number }>;
}

export interface EvaluationResult {
  key: string;
  value: unknown;
  variation: string | null;
  reason: string;
  ruleId?: string;
  bucket?: number;
  errorMessage?: string;
}

export type BulkAction = 'enable' | 'disable' | 'archive' | 'restore';

export interface BulkResult {
  action: BulkAction;
  environment: string | null;
  /** review_required: the environment needs a reviewed change request for this, so nothing was applied. */
  results: Array<{ key: string; status: 'updated' | 'unchanged' | 'not_found' | 'quota_exceeded' | 'review_required'; message?: string }>;
  updated: number;
  rulesetVersions: Record<string, number>;
}

export type ScheduledChange =
  | { kind: 'turn_on' }
  | { kind: 'turn_off' }
  | { kind: 'rollout'; percentage: number }
  | { kind: 'draft'; draft: Record<string, unknown> };

export interface Schedule {
  id: string;
  envKey: string;
  envName: string;
  kind: ScheduledChange['kind'];
  summary: string;
  runAt: number;
  status: 'pending' | 'running' | 'applied' | 'cancelled' | 'failed';
  createdByEmail: string;
  createdAt: number;
  appliedAt: number | null;
  error: string | null;
  change: ScheduledChange;
}

export interface RolloutPlanStep {
  percentage: number;
  at: number;
  status: 'pending' | 'applied' | 'skipped' | 'failed';
  appliedAt: number | null;
  error?: string | null;
}

export interface RolloutPlan {
  id: string;
  flagKey?: string;
  environment: { key: string; name: string };
  variation: string;
  /** The variation everyone else gets. */
  otherVariation?: string;
  status: 'running' | 'paused' | 'completed' | 'cancelled';
  pausedReason: string | null;
  steps: RolloutPlanStep[];
  /** Percentage of the last applied step, or null before the first one. */
  currentPercentage?: number | null;
  /** When the next step applies, for a running plan. */
  nextStepAt?: number | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number | null;
}
