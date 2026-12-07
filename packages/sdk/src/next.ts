import * as React from 'react';
import { filterRulesetForClient, verifyRulesetEd25519, type RulesetV1 } from '@x1991/toggle-engine';
import { ToggleError } from './client.ts';

export { ToggleNextProvider, type ToggleNextProviderProps } from './next-provider.tsx';

const DEFAULT_BASE_URL = 'https://toggle.x1991labs.com';

export interface ToggleSnapshotOptions {
  /**
   * SDK key used on the server. A client key (`tgl_cli_...`) is the safest choice:
   * server-only flags never leave Toggle. A server key works too; with
   * `clientSide: true` its server-only flags are removed before returning.
   */
  sdkKey: string;
  baseUrl?: string;
  /**
   * Return only flags marked available to client SDKs, plus the segments they use
   * (default true). Set false only for snapshots that never reach the browser.
   */
  clientSide?: boolean;
  /** Verify the `X-Toggle-Signature` with the environment's Ed25519 public key. */
  signingPublicKey?: string;
  /** Give up after this long and return null (default 3000 ms). */
  timeoutMs?: number;
  /** Extra fetch options, e.g. `{ next: { revalidate: 5 } }` or `{ cache: 'no-store' }`. */
  fetchInit?: RequestInit & Record<string, unknown>;
  /** Custom fetch (tests). Calls with a custom fetch are not deduplicated. */
  fetch?: typeof globalThis.fetch;
  /** Called when the snapshot could not be loaded; the function then returns null. */
  onError?: (err: Error) => void;
}

type Loader = (
  sdkKey: string,
  baseUrl: string,
  clientSide: boolean,
  signingPublicKey: string,
  timeoutMs: number,
  fetchInitJson: string,
) => Promise<RulesetV1>;

async function loadSnapshot(
  fetchImpl: typeof globalThis.fetch,
  sdkKey: string,
  baseUrl: string,
  clientSide: boolean,
  signingPublicKey: string,
  timeoutMs: number,
  fetchInit: RequestInit & Record<string, unknown>,
): Promise<RulesetV1> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/v1/sdk/ruleset`, {
      ...fetchInit,
      method: 'GET',
      headers: { Authorization: `Bearer ${sdkKey}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new ToggleError('UNAUTHORIZED', `SDK key rejected (${res.status}). Check the key passed to getToggleSnapshot.`, res.status);
    }
    if (!res.ok) throw new ToggleError('HTTP_ERROR', `Ruleset fetch failed with HTTP ${res.status}`, res.status);
    const ruleset = (await res.json()) as RulesetV1;
    if (!ruleset || ruleset.schema !== 'toggle.ruleset/v1' || typeof ruleset.flags !== 'object') {
      throw new ToggleError('INVALID_RULESET', 'Ruleset response was not a toggle.ruleset/v1 document');
    }
    if (signingPublicKey) {
      const signature = res.headers.get('X-Toggle-Signature');
      if (!signature || !(await verifyRulesetEd25519(ruleset, signature, signingPublicKey))) {
        throw new ToggleError('SIGNATURE_INVALID', 'Ruleset signature verification failed; not using it.');
      }
    }
    return clientSide ? filterRulesetForClient(ruleset) : ruleset;
  } catch (err) {
    if (controller.signal.aborted) {
      throw new ToggleError('TIMEOUT', `Toggle did not answer within ${timeoutMs} ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const uncachedLoader: Loader = (sdkKey, baseUrl, clientSide, signingPublicKey, timeoutMs, fetchInitJson) =>
  loadSnapshot(
    globalThis.fetch,
    sdkKey,
    baseUrl,
    clientSide,
    signingPublicKey,
    timeoutMs,
    JSON.parse(fetchInitJson) as RequestInit & Record<string, unknown>,
  );

// React's `cache` dedupes calls within one Server Components request. It exists in
// React 19 (a no-op outside Server Components); on older React we simply don't cache.
const reactCache = (React as unknown as { cache?: <T extends (...args: never[]) => unknown>(fn: T) => T }).cache;
const cachedLoader: Loader = typeof reactCache === 'function' ? reactCache(uncachedLoader) : uncachedLoader;

/**
 * Loads a ruleset in a Server Component (or any server code) to pass to the
 * React provider's `bootstrap` prop, so the first render already has flags.
 * Deduplicated per request with React `cache`. Returns null if Toggle cannot be
 * reached, so a page never fails to render because of flags.
 *
 * ```tsx
 * const bootstrap = await getToggleSnapshot({ sdkKey: process.env.TOGGLE_CLIENT_KEY! });
 * return <ToggleNextProvider sdkKey={process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY} bootstrap={bootstrap}>...
 * ```
 */
export async function getToggleSnapshot(options: ToggleSnapshotOptions): Promise<RulesetV1 | null> {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const clientSide = options.clientSide ?? true;
  const signingPublicKey = options.signingPublicKey?.trim() ?? '';
  const timeoutMs = options.timeoutMs ?? 3_000;
  try {
    if (!options.sdkKey) throw new ToggleError('NOT_CONFIGURED', 'getToggleSnapshot needs an sdkKey');
    if (options.fetch) {
      return await loadSnapshot(
        options.fetch,
        options.sdkKey,
        baseUrl,
        clientSide,
        signingPublicKey,
        timeoutMs,
        options.fetchInit ?? {},
      );
    }
    return await cachedLoader(
      options.sdkKey,
      baseUrl,
      clientSide,
      signingPublicKey,
      timeoutMs,
      JSON.stringify(options.fetchInit ?? {}),
    );
  } catch (err) {
    try {
      options.onError?.(err instanceof Error ? err : new Error(String(err)));
    } catch {
      /* ignore */
    }
    return null;
  }
}
