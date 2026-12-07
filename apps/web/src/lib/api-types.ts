export type AuthMode = 'clerk' | 'local';
export type Role = 'admin' | 'member' | 'viewer';
export type PlanId = 'free' | 'pro' | 'team';

export interface UserDto {
  id: string;
  email: string;
  name: string;
}

export interface ProjectSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  flagCount: number;
  environmentCount: number;
  createdAt: string;
}

export interface EnvironmentSummary {
  id: string;
  projectId: string;
  key: string;
  name: string;
  isProtected: boolean;
  sortOrder: number;
  rulesetVersion: number;
}

export interface SdkKeySummary {
  id: string;
  environmentId: string;
  kind: 'server' | 'client';
  label: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}
