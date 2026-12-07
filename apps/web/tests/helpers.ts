import { DEV_COOKIE, DEV_IDENTITIES, signDevSession } from '../src/server/adapters/identity/local.ts';
import { clearMemoryRulesetStoreForTests } from '../src/server/adapters/ruleset-store/index.ts';
import { closeDb, getDb } from '../src/server/db.ts';

export async function resetDatabase(): Promise<void> {
  await closeDb();
  clearMemoryRulesetStoreForTests();
  process.env.TOGGLE_PGLITE_DIR = 'memory://';
  await getDb();
}

export function cookieForIdentity(key: 'admin' | 'member' | 'viewer' | 'outsider'): string {
  const id = DEV_IDENTITIES.find((i) => i.key === key)!;
  const token = signDevSession({
    user: id.user,
    org: id.org,
    role: id.role,
    iat: Date.now(),
  });
  return `${DEV_COOKIE}=${token}`;
}

export function authedRequest(
  url: string,
  cookie: string,
  init: RequestInit = {},
): Request {
  const headers = new Headers(init.headers);
  headers.set('cookie', cookie);
  if (init.method && init.method !== 'GET') {
    headers.set('origin', new URL(url).origin);
  }
  if (init.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  return new Request(url, { ...init, headers });
}

export function ctx<P extends Record<string, string>>(params: P): { params: Promise<P> } {
  return { params: Promise.resolve(params) };
}
