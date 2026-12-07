import { AsyncLocalStorage } from 'node:async_hooks';
import { getDb, type Param, type Queryable, type Row } from './adapters/database/index.ts';

export { closeDb, getDb, withRequestScope } from './adapters/database/index.ts';
export type { Database, Param, Queryable } from './adapters/database/index.ts';

const scope = new AsyncLocalStorage<Queryable>();
const current = async (): Promise<Queryable> => scope.getStore() ?? (await getDb());

function clean(params: Param[]): Param[] {
  let out: Param[] | null = null;
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (typeof p === 'string' && p.includes('\u0000')) {
      out ??= params.slice();
      out[i] = p.replaceAll('\u0000', '');
    }
  }
  return out ?? params;
}

export function jsonb(value: unknown): string {
  const scrub = (v: unknown): unknown => {
    if (typeof v === 'string') return v.includes('\u0000') ? v.replaceAll('\u0000', '') : v;
    if (Array.isArray(v)) return v.map(scrub);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [scrub(k) as string, scrub(x)]));
    }
    return v;
  };
  return JSON.stringify(scrub(value)) ?? 'null';
}

export async function query<T = Row>(sql: string, params: Param[] = []): Promise<T[]> {
  return (await current()).query<T>(sql, clean(params));
}

export async function maybeOne<T = Row>(sql: string, params: Param[] = []): Promise<T | undefined> {
  return (await query<T>(sql, params))[0];
}

export async function one<T = Row>(sql: string, params: Param[] = []): Promise<T> {
  const row = await maybeOne<T>(sql, params);
  if (row === undefined) throw new Error('Expected a row, got none');
  return row;
}

export async function exec(sql: string, params: Param[] = []): Promise<number> {
  return (await current()).exec(sql, clean(params));
}

export async function tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
  const outer = scope.getStore();
  if (outer) return fn(outer);
  const db = await getDb();
  return db.transaction((q) => scope.run(q, () => fn(q)));
}

export function outsideTx<T>(fn: () => Promise<T>): Promise<T> {
  return scope.exit(fn);
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as { code?: unknown; constraint?: unknown } | null;
  if (!e || e.code !== '23505') return false;
  return constraint === undefined || e.constraint === constraint;
}
