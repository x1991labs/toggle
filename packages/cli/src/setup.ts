import { access, readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { ToggleError } from './api.ts';
import type { EnvVars } from './config.ts';
import { assertEnvName, gitCheckIgnore, readEnvVar, upsertEnvVar, type GitCheck, type GitIgnoreStatus } from './envfile.ts';
import type { CreatedKey, Toggle } from './ops.ts';
import type { VerifyResult } from './types.ts';

export const SERVER_KEY_VAR = 'TOGGLE_SDK_KEY';
export const CLIENT_KEY_VAR = 'NEXT_PUBLIC_TOGGLE_CLIENT_KEY';
export const VITE_CLIENT_KEY_VAR = 'VITE_TOGGLE_CLIENT_KEY';
/** Variables `verify` looks for when none is named, in order. */
export const SDK_KEY_VARS = [SERVER_KEY_VAR, CLIENT_KEY_VAR, VITE_CLIENT_KEY_VAR] as const;
export const CLI_DOCS_URL = 'https://toggle.x1991labs.com/docs/cli';

export function displayPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path;
}

export function defaultKeyVariable(kind: 'server' | 'client'): string {
  return kind === 'server' ? SERVER_KEY_VAR : CLIENT_KEY_VAR;
}

/** True when the package.json in `cwd` lists vite in dependencies or devDependencies. */
export async function usesVite(cwd: string): Promise<boolean> {
  let pkg: unknown;
  try {
    pkg = JSON.parse(await readFile(resolve(cwd, 'package.json'), 'utf8'));
  } catch {
    return false;
  }
  if (!pkg || typeof pkg !== 'object') return false;
  const { dependencies, devDependencies } = pkg as Record<string, unknown>;
  return [dependencies, devDependencies].some((deps) => Boolean(deps && typeof deps === 'object' && 'vite' in deps));
}

/**
 * The variable a new key is stored under: TOGGLE_SDK_KEY for server keys; for client keys
 * VITE_TOGGLE_CLIENT_KEY in a Vite project (vite in cwd's package.json), else NEXT_PUBLIC_TOGGLE_CLIENT_KEY.
 */
export async function keyVariableFor(kind: 'server' | 'client', cwd: string): Promise<string> {
  if (kind === 'server') return SERVER_KEY_VAR;
  return (await usesVite(cwd)) ? VITE_CLIENT_KEY_VAR : CLIENT_KEY_VAR;
}

export interface WrittenKey {
  key: Omit<CreatedKey, 'prefix'>;
  wrote: { file: string; variable: string; action: 'added' | 'replaced' };
  gitignored: GitIgnoreStatus;
}

/** Creates an SDK key and stores it in a dotenv file. The secret never appears in the return value. */
export async function createKeyIntoEnvFile(
  toggle: Toggle,
  input: {
    env: string;
    kind: 'server' | 'client';
    file: string;
    cwd: string;
    variable?: string | undefined;
    label?: string | undefined;
    project?: string | undefined;
    gitCheck?: GitCheck | undefined;
  },
): Promise<WrittenKey> {
  const variable = input.variable ?? (await keyVariableFor(input.kind, input.cwd));
  assertEnvName(variable);
  const path = resolve(input.cwd, input.file);
  const { key, secret } = await toggle.createSdkKey(input.env, input.kind, input.label ?? 'Created by the Toggle CLI', input.project);
  const action = await upsertEnvVar(path, variable, secret);
  const gitignored = (input.gitCheck ?? gitCheckIgnore)(path, input.cwd);
  return {
    key: { id: key.id, kind: key.kind, label: key.label, environment: key.environment },
    wrote: { file: displayPath(input.cwd, path), variable, action },
    gitignored,
  };
}

export interface LocatedKey {
  secret: string;
  source: string;
  variable: string;
}

/**
 * Finds an SDK key: in `envFile` if given, otherwise in the process environment, then .env.local, then .env.
 * Without `variable` it looks for TOGGLE_SDK_KEY, NEXT_PUBLIC_TOGGLE_CLIENT_KEY and VITE_TOGGLE_CLIENT_KEY, in that order.
 */
export async function locateSdkKey(input: {
  cwd: string;
  env: EnvVars;
  envFile?: string | undefined;
  variable?: string | undefined;
}): Promise<LocatedKey> {
  const names: string[] = input.variable ? [input.variable] : [...SDK_KEY_VARS];
  names.forEach(assertEnvName);

  const fromFile = async (file: string): Promise<LocatedKey | undefined> => {
    const path = resolve(input.cwd, file);
    for (const name of names) {
      const v = await readEnvVar(path, name);
      if (v) return { secret: v, source: displayPath(input.cwd, path), variable: name };
    }
    return undefined;
  };

  let found: LocatedKey | undefined;
  if (input.envFile) {
    try {
      await access(resolve(input.cwd, input.envFile));
    } catch {
      throw new ToggleError(`${input.envFile} does not exist.`, 'not_found');
    }
    found = await fromFile(input.envFile);
  } else {
    for (const name of names) {
      const v = input.env[name];
      if (v) {
        found = { secret: v, source: 'the environment', variable: name };
        break;
      }
    }
    for (const file of ['.env.local', '.env']) {
      if (found) break;
      found = await fromFile(file);
    }
  }
  if (!found) {
    const where = input.envFile ? `in ${input.envFile}` : 'in the environment, .env.local or .env';
    throw new ToggleError(
      `No SDK key found ${where}. Looked for ${orList(names)}. Create one with: toggle keys create --env development --write .env.local. See ${CLI_DOCS_URL}`,
      'not_found',
    );
  }
  return found;
}

function orList(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;
}

export interface VerifiedKey {
  ok: boolean;
  source: string;
  variable: string;
  project: string;
  environment: string;
  keyKind: 'server' | 'client';
  rulesetVersion: number;
  flagCount: number;
  flags: VerifyResult['flags'];
}

/** Locates and verifies an SDK key. The result names where the key came from but never contains it. */
export async function verifyLocalKey(
  toggle: Toggle,
  input: { cwd: string; env: EnvVars; envFile?: string | undefined; variable?: string | undefined },
): Promise<VerifiedKey> {
  const found = await locateSdkKey(input);
  const r = await toggle.verifySdkKey(found.secret, `${found.source} (${found.variable})`);
  return {
    ok: r.ok,
    source: found.source,
    variable: found.variable,
    project: r.projectKey,
    environment: r.environmentKey,
    keyKind: r.keyKind,
    rulesetVersion: r.rulesetVersion,
    flagCount: r.flagCount,
    flags: r.flags,
  };
}
