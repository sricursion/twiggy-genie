import { Pool, types } from 'pg';
import type { PGlite } from '@electric-sql/pglite';

export type Row = Record<string, any>;
export interface Queryable {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Database extends Queryable {
  /** Runs fn in one transaction. A thrown error rolls everything back. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Postgres text cannot hold the NUL character, so it is dropped here once for every query. */
const storable = (params: unknown[] = []): any[] =>
  params.map((p) => (typeof p === 'string' ? p.replaceAll('\0', '') : Array.isArray(p) ? storable(p) : p));

function postgres(url: string): Database {
  types.setTypeParser(types.builtins.INT8, Number);
  // The driver treats both the same today but warns that "require" will become weaker.
  const connectionString = url.replace('sslmode=require', 'sslmode=verify-full');
  const pool = new Pool({ connectionString, max: 5, idleTimeoutMillis: 10_000 });
  pool.on('error', (error) => console.error('idle database client failed', error.message));
  return {
    query: async (sql, params) => (await pool.query(sql, storable(params))).rows,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await fn({
          query: async (sql, params) => (await client.query(sql, storable(params))).rows,
        });
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** In-process Postgres for local development and tests. */
export function embedded(lite: PGlite): Database {
  return {
    query: async (sql, params) => (await lite.query(sql, storable(params))).rows as any[],
    tx: (fn) =>
      lite.transaction((t) =>
        fn({ query: async (sql, params) => (await t.query(sql, storable(params))).rows as any[] }),
      ) as Promise<any>,
    close: () => lite.close(),
  };
}

const store = globalThis as unknown as { __twiggyDb?: Promise<Database> };

async function open(): Promise<Database> {
  const url = process.env.DATABASE_URL;
  if (url) return postgres(url);
  if (process.env.VERCEL) throw new Error('DATABASE_URL is not set');
  const { PGlite } = await import('@electric-sql/pglite');
  const { mkdir } = await import('node:fs/promises');
  await mkdir('.data', { recursive: true });
  return embedded(await PGlite.create('.data/pg'));
}

export function db(): Promise<Database> {
  return (store.__twiggyDb ??= open());
}

/** Tests swap in their own database. */
export function useDatabase(database: Database): void {
  store.__twiggyDb = Promise.resolve(database);
}
