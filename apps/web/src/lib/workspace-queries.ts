'use client';

import { peekApi, prefetchApi } from '@/lib/client-api';

/** Every GET the workspace pages make, so pages and prefetching agree on URLs. */
export const Q = {
  me: '/api/auth/me',
  projects: (org: string) => `/api/orgs/${org}/projects`,
  envs: (org: string, project: string) => `/api/orgs/${org}/projects/${project}/environments`,
  flags: (org: string, project: string, env: string) =>
    `/api/orgs/${org}/projects/${project}/flags?env=${encodeURIComponent(env)}`,
  /** A filtered or paged flag list. With no filters this is exactly `flags`, so both share a cache entry. */
  flagList: (
    org: string,
    project: string,
    env: string,
    params: { q?: string; state?: 'on' | 'off'; tag?: string; type?: string; limit?: number; cursor?: string } = {},
  ) => {
    const extra = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined && value !== '') extra.set(name, String(value));
    }
    const base = `/api/orgs/${org}/projects/${project}/flags?env=${encodeURIComponent(env)}`;
    return extra.size > 0 ? `${base}&${extra.toString()}` : base;
  },
  archivedFlags: (org: string, project: string) => `/api/orgs/${org}/projects/${project}/flags?archived=true`,
  staleFlags: (org: string, project: string, days = 30) => `/api/orgs/${org}/projects/${project}/flags/stale?days=${days}`,
  flag: (org: string, project: string, flag: string) => `/api/orgs/${org}/projects/${project}/flags/${flag}`,
  segments: (org: string, project: string, env: string) =>
    `/api/orgs/${org}/projects/${project}/environments/${env}/segments`,
  keys: (org: string, project: string, env: string) => `/api/orgs/${org}/projects/${project}/environments/${env}/keys`,
  audit: (org: string, resourceType = '') =>
    `/api/orgs/${org}/audit${resourceType ? `?resourceType=${encodeURIComponent(resourceType)}` : ''}`,
  billing: (org: string) => `/api/orgs/${org}/billing`,
  usage: (org: string) => `/api/orgs/${org}/usage`,
  members: (org: string) => `/api/orgs/${org}/members`,
};

/** The environment a page shows: the one asked for if it exists, else the first. */
export function pickEnv(envs: { key: string }[] | undefined, preferred: string): string {
  if (!envs || envs.length === 0) return preferred;
  return envs.some((e) => e.key === preferred) ? preferred : envs[0]!.key;
}

function defaultEnv(org: string, project: string): string {
  return pickEnv(peekApi<{ environments: { key: string }[] }>(Q.envs(org, project))?.environments, 'development');
}

/** The reads a workspace page makes on open, for warming the cache before it is shown. */
export function pageQueries(href: string, org: string, project: string): string[] {
  const env = defaultEnv(org, project);
  if (href === '/app') return [Q.envs(org, project), Q.flags(org, project, env)];
  if (href.endsWith('/segments')) return [Q.envs(org, project), Q.segments(org, project, env)];
  if (href.endsWith('/environments')) return [Q.envs(org, project), Q.keys(org, project, env)];
  if (href === '/app/audit') return [Q.audit(org)];
  if (href === '/app/settings') return [Q.billing(org), Q.usage(org), Q.members(org)];
  const flag = href.match(/\/flags\/([^/?#]+)/)?.[1];
  if (flag) return [Q.flag(org, project, flag)];
  return [];
}

export function prefetchPage(href: string, org: string | undefined, project: string | undefined): void {
  if (!org || !project) return;
  prefetchApi(pageQueries(href, org, project));
}
