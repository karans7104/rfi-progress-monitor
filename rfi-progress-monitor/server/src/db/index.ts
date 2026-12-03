import pg from 'pg';

export interface QueryResult<T> {
  rows: T[];
}

/** Anything that can run a parameterised query: the pool, or a client inside a transaction. */
export interface Q {
  query<T = any>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Db extends Q {
  kind: 'postgres' | 'pglite';
  /** Runs fn inside BEGIN/COMMIT; rolls back on any error. */
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  /** Runs a multi-statement SQL script (migrations). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

// Return DATE columns as plain 'YYYY-MM-DD' strings instead of shifting them through local time.
pg.types.setTypeParser(1082, (v: string) => v);
// NUMERIC -> number (plan km values are small).
pg.types.setTypeParser(1700, (v: string) => Number(v));

function createPostgres(url: string): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    ssl: /sslmode=require|render\.com|railway/.test(url) ? { rejectUnauthorized: false } : undefined,
  });
  return {
    kind: 'postgres',
    query: (text, params) => pool.query(text, params as any[]) as any,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({ query: (t, p) => client.query(t, p as any[]) as any });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    async exec(sql) {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

async function createPglite(dir: string): Promise<Db> {
  const { PGlite, types } = await import('@electric-sql/pglite');
  const { btree_gist } = await import('@electric-sql/pglite/contrib/btree_gist');
  const parsers = {
    [types.DATE]: (v: string) => v,
    [types.NUMERIC]: (v: string) => Number(v),
  };
  // Note: PGlite ignores the options object if the first argument is undefined, so pass dataDir inside it.
  const db = new PGlite({ ...(dir ? { dataDir: dir } : {}), extensions: { btree_gist }, parsers });
  await db.waitReady;
  return {
    kind: 'pglite',
    query: (text, params) => db.query(text, params as any[]) as any,
    tx: (fn) => db.transaction((tx) => fn({ query: (t, p) => tx.query(t, p as any[]) as any })),
    async exec(sql) {
      await db.exec(sql);
    },
    close: () => db.close(),
  };
}

export async function createDb(opts: { url?: string; pgliteDir?: string } = {}): Promise<Db> {
  if (opts.url) return createPostgres(opts.url);
  return createPglite(opts.pgliteDir ?? '');
}
