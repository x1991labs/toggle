export type Param = string | number | boolean | null | Uint8Array | Date;
export type Row = Record<string, unknown>;

export const INT8_OID = 20;

export interface Queryable {
  query<T = Row>(sql: string, params?: Param[]): Promise<T[]>;
  exec(sql: string, params?: Param[]): Promise<number>;
  script(sql: string): Promise<void>;
}

export interface Database extends Queryable {
  driver: 'pg' | 'pglite';
  transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
