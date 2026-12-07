import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_BASE_URL } from './version.ts';

/** Environment variables, as in `process.env`. */
export type EnvVars = Record<string, string | undefined>;

/** What `toggle login` saves. The token never leaves this file except as an Authorization header. */
export interface StoredConfig {
  baseUrl?: string;
  token?: string;
  org?: string;
  project?: string;
}

export function defaultConfigPath(env: EnvVars = process.env): string {
  if (env.TOGGLE_CONFIG) return env.TOGGLE_CONFIG;
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config');
  return join(base, 'toggle', 'config.json');
}

export async function loadConfig(path: string): Promise<StoredConfig> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const obj = parsed as Record<string, unknown>;
    const out: StoredConfig = {};
    for (const key of ['baseUrl', 'token', 'org', 'project'] as const) {
      if (typeof obj[key] === 'string' && obj[key]) out[key] = obj[key] as string;
    }
    return out;
  } catch {
    throw new Error(`${path} is not valid JSON. Delete it and run "toggle login" again.`);
  }
}

/** Writes the config with owner-only permissions (0600 file, 0700 directory). */
export async function saveConfig(path: string, config: StoredConfig): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // writeFile keeps the mode of an existing file, so tighten it explicitly.
  await chmod(path, 0o600);
}

export async function removeConfig(path: string): Promise<void> {
  await rm(path, { force: true });
}

export interface ResolvedSettings {
  baseUrl: string;
  token: string | undefined;
  /** Where the token came from, for messages. */
  tokenSource: 'flag' | 'env' | 'config' | 'none';
  org: string | undefined;
  project: string | undefined;
}

/** Flags beat environment variables, which beat the saved config. */
export function resolveSettings(
  flags: { baseUrl?: string | undefined; token?: string | undefined; org?: string | undefined; project?: string | undefined },
  env: EnvVars,
  stored: StoredConfig,
): ResolvedSettings {
  const baseUrl = normalizeBaseUrl(flags.baseUrl || env.TOGGLE_BASE_URL || stored.baseUrl || DEFAULT_BASE_URL);
  let token: string | undefined;
  let tokenSource: ResolvedSettings['tokenSource'] = 'none';
  if (flags.token) {
    token = flags.token;
    tokenSource = 'flag';
  } else if (env.TOGGLE_TOKEN) {
    token = env.TOGGLE_TOKEN;
    tokenSource = 'env';
  } else if (stored.token && sameServer(stored.baseUrl, baseUrl)) {
    token = stored.token;
    tokenSource = 'config';
  }
  // A saved org or project belongs to the saved token; ignore them when another token is in use.
  const storedApplies = tokenSource === 'config' || tokenSource === 'none';
  return {
    baseUrl,
    token,
    tokenSource,
    org: flags.org || env.TOGGLE_ORG || (storedApplies ? stored.org : undefined),
    project: flags.project || env.TOGGLE_PROJECT || (storedApplies ? stored.project : undefined),
  };
}

function sameServer(stored: string | undefined, current: string): boolean {
  return normalizeBaseUrl(stored || DEFAULT_BASE_URL) === current;
}

export function normalizeBaseUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`"${url}" is not a valid URL. Pass something like https://toggle.x1991labs.com.`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`"${url}" must start with https:// or http://.`);
  }
  if (parsed.protocol === 'http:' && !isLocalHost(parsed.hostname)) {
    throw new Error(`Refusing to send a token over plain http to ${parsed.host}. Use https://.`);
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host.endsWith('.localhost') ||
    host.endsWith('.test')
  );
}
