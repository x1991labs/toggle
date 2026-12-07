import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from '../../env.ts';
import { getBindings } from '../cloudflare/index.ts';
import type { Database } from './types.ts';

export type { Database, Param, Queryable, Row } from './types.ts';

interface RequestScope {
  db?: Promise<Database>;
  analyticsEvents: number;
}

export type DatabaseTarget =
  | { kind: 'hyperdrive'; connectionString: string }
  | { kind: 'url'; connectionString: string }
  | { kind: 'pglite' };

export function selectDatabaseTarget(input: {
  isWorkers: boolean;
  isProduction: boolean;
  hyperdrive?: { connectionString?: unknown } | null;
  databaseUrl: string | null;
}): DatabaseTarget {
  const viaHyperdrive = input.hyperdrive?.connectionString;
  if (input.isWorkers && typeof viaHyperdrive === 'string' && viaHyperdrive.trim() !== '') {
    return { kind: 'hyperdrive', connectionString: viaHyperdrive };
  }
  if (input.databaseUrl) return { kind: 'url', connectionString: input.databaseUrl };
  if (input.isWorkers) {
    throw new Error('No database configured: bind HYPERDRIVE in wrangler.jsonc or set DATABASE_URL');
  }
  if (input.isProduction) {
    throw new Error('DATABASE_URL is required in production; refusing embedded PGlite');
  }
  return { kind: 'pglite' };
}

const globals = globalThis as unknown as { __toggleDb?: { key: string; db: Promise<Database> } };
const requestScope = new AsyncLocalStorage<RequestScope>();

async function open(ephemeral: boolean): Promise<Database> {
  const target = selectDatabaseTarget({
    isWorkers: config.isWorkers,
    isProduction: config.isStrictProduction,
    hyperdrive: config.isWorkers ? getBindings()?.HYPERDRIVE : null,
    databaseUrl: config.databaseUrl,
  });
  if (target.kind !== 'pglite') {
    const { openPg } = await import('./pg.ts');
    return openPg(target.connectionString, {
      max: ephemeral ? Math.min(config.dbPoolMax, 3) : config.dbPoolMax,
      ephemeral,
      tls: target.kind === 'hyperdrive' ? 'off' : 'configured',
    });
  }
  const { openPglite } = await import('./pglite.ts');
  const db = await openPglite(config.pgliteDir, config.pgliteModule);
  const { applyMigrations } = await import('../../migrate.ts');
  await applyMigrations(db);
  return db;
}

export function getDb(): Promise<Database> {
  if (config.isWorkers) {
    const scope = requestScope.getStore();
    if (!scope) throw new Error('Database used outside a request scope');
    scope.db ??= open(true);
    return scope.db;
  }
  const key = config.databaseUrl ?? `pglite:${config.pgliteDir}`;
  if (globals.__toggleDb?.key !== key) {
    const db = open(false);
    globals.__toggleDb = { key, db };
    db.catch(() => {
      if (globals.__toggleDb?.db === db) globals.__toggleDb = undefined;
    });
  }
  return globals.__toggleDb!.db;
}

export async function withRequestScope<T>(fn: () => Promise<T>): Promise<T> {
  const scope: RequestScope = { analyticsEvents: 0 };
  if (!config.isWorkers) return requestScope.run(scope, fn);
  try {
    return await requestScope.run(scope, fn);
  } finally {
    if (scope.db) {
      await scope.db.then((db) => db.close()).catch(() => {});
    }
  }
}

export function takeAnalyticsSlot(max: number): boolean {
  const scope = requestScope.getStore();
  if (!scope) return true;
  if (scope.analyticsEvents >= max) return false;
  scope.analyticsEvents++;
  return true;
}

export async function closeDb(): Promise<void> {
  const current = globals.__toggleDb;
  globals.__toggleDb = undefined;
  if (current) await (await current.db.catch(() => null))?.close();
}
