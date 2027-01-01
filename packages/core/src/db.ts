import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export interface Queryable {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Runs several statements without parameters. */
  exec(sql: string): Promise<unknown>;
}
export interface Db extends Queryable {
  tx<T>(work: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function connectPostgres(url: string): Db {
  const pool = new pg.Pool({ connectionString: url });
  pool.on('error', (error) => console.error('Idle database connection failed:', error.message));
  const wrap = (client: pg.Pool | pg.PoolClient): Queryable => ({
    query: async <T>(sql: string, params?: unknown[]) => ({ rows: (await client.query(sql, params)).rows as T[] }),
    exec: (sql) => client.query(sql),
  });
  return {
    ...wrap(pool),
    async tx(work) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query('begin');
        const result = await work(wrap(client));
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback').catch((e: Error) => (broken = e));
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

/** Postgres compiled to WebAssembly, so tests and local development need no database server. */
async function connectEmbedded(directory?: string): Promise<Db> {
  const lite = await PGlite.create(directory);
  return {
    query: (sql, params) => lite.query(sql, params),
    exec: (sql) => lite.exec(sql),
    tx: (work) =>
      lite.transaction((t) => work({ query: (sql, params) => t.query(sql, params), exec: (sql) => t.exec(sql) })),
    close: () => lite.close(),
  };
}

export const connect = async (options: { url?: string | undefined; directory?: string }): Promise<Db> =>
  options.url ? connectPostgres(options.url) : connectEmbedded(options.directory);

export async function migrate(db: Db): Promise<void> {
  const directory = new URL('./migrations/', import.meta.url);
  const files = (await readdir(directory)).filter((f) => f.endsWith('.sql')).sort();
  await db.tx(async (tx) => {
    // Several servers may start at once.
    await tx.query('select pg_advisory_xact_lock(1)');
    await tx.exec('create table if not exists schema_migrations (name text primary key)');
    const { rows } = await tx.query<{ name: string }>('select name from schema_migrations');
    const applied = new Set(rows.map((r) => r.name));
    for (const file of files) {
      if (applied.has(file)) continue;
      await tx.exec(await readFile(new URL(file, directory), 'utf8'));
      await tx.query('insert into schema_migrations (name) values ($1)', [file]);
    }
  });
}
