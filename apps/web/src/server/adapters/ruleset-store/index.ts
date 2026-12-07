import { config } from '../../env.ts';
import { getBindings } from '../cloudflare/index.ts';

export interface CachedRulesetRecord {
  version: number;
  etag: string;
  signature: string;
  payloadJson: string;
  publishedAt: number;
}

export interface RulesetStore {
  get(environmentId: string, scope: 'server' | 'client'): Promise<CachedRulesetRecord | null>;
  put(environmentId: string, scope: 'server' | 'client', record: CachedRulesetRecord): Promise<void>;
  del(environmentId: string): Promise<void>;
}

const memoryStore = new Map<string, CachedRulesetRecord>();

function keyFor(environmentId: string, scope: 'server' | 'client'): string {
  return `env:${environmentId}:${scope}`;
}

export function getRulesetStore(): RulesetStore {
  const mode = config.rulesetStoreMode;
  const bindings = mode === 'kv' ? getBindings() : null;
  const kv = bindings?.TOGGLE_RULESETS;
  const r2 = bindings?.TOGGLE_SNAPSHOTS;

  if (kv) {
    return {
      async get(environmentId, scope) {
        const raw = await kv.get(keyFor(environmentId, scope), 'json');
        return (raw as CachedRulesetRecord | null) ?? null;
      },
      async put(environmentId, scope, record) {
        await kv.put(keyFor(environmentId, scope), JSON.stringify(record));
        if (r2 && scope === 'server') {
          await r2.put(`snapshots/${environmentId}/v${record.version}.json`, record.payloadJson).catch(() => {});
        }
      },
      async del(environmentId) {
        await Promise.all([
          kv.delete(keyFor(environmentId, 'server')),
          kv.delete(keyFor(environmentId, 'client')),
        ]);
      },
    };
  }

  return {
    async get(environmentId, scope) {
      return memoryStore.get(keyFor(environmentId, scope)) ?? null;
    },
    async put(environmentId, scope, record) {
      memoryStore.set(keyFor(environmentId, scope), record);
    },
    async del(environmentId) {
      memoryStore.delete(keyFor(environmentId, 'server'));
      memoryStore.delete(keyFor(environmentId, 'client'));
    },
  };
}

export function clearMemoryRulesetStoreForTests(): void {
  memoryStore.clear();
}
