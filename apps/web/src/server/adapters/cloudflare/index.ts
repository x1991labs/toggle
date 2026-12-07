import { getCloudflareContext } from '@opennextjs/cloudflare';

export interface CloudflareBindings {
  HYPERDRIVE?: { connectionString?: string };
  TOGGLE_RULESETS?: {
    get(key: string, type?: 'text' | 'json'): Promise<unknown>;
    put(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };
  TOGGLE_SNAPSHOTS?: {
    put(key: string, value: string): Promise<void>;
    get(key: string): Promise<{ text(): Promise<string> } | null>;
  };
  SDK_RATE_LIMITER?: { limit(opts: { key: string }): Promise<{ success: boolean }> };
  AUTH_RATE_LIMITER?: { limit(opts: { key: string }): Promise<{ success: boolean }> };
}

export function getBindings(): CloudflareBindings | null {
  if (typeof navigator === 'undefined' || navigator.userAgent !== 'Cloudflare-Workers') {
    return null;
  }
  try {
    return (getCloudflareContext()?.env as CloudflareBindings | undefined) ?? null;
  } catch {
    return null;
  }
}
