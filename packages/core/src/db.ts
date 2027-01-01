import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { type Vocabulary, MILITARY } from '@military/domain';

export interface Queryable {
  /** The installation's terms. Every service reads them from the connection it is given; see `connect`. */
  readonly vocabulary: Vocabulary;
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Runs several statements without parameters. */
  exec(sql: string): Promise<unknown>;
}
export interface Db extends Queryable {
  tx<T>(work: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function connectPostgres(url: string, vocabulary: Vocabulary): Db {
  const pool = new pg.Pool({ connectionString: url });
  pool.on('error', (error) => console.error('Idle database connection failed:', error.message));
  const wrap = (client: pg.Pool | pg.PoolClient): Queryable => ({
    vocabulary,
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
async function connectEmbedded(directory: string | undefined, vocabulary: Vocabulary): Promise<Db> {
  const lite = await PGlite.create(directory);
  return {
    vocabulary,
    query: (sql, params) => lite.query(sql, params),
    exec: (sql) => lite.exec(sql),
    tx: (work) =>
      lite.transaction((t) => work({ vocabulary, query: (sql, params) => t.query(sql, params), exec: (sql) => t.exec(sql) })),
    close: () => lite.close(),
  };
}

export interface ConnectOptions {
  /** A Postgres connection string. Without one, embedded Postgres is used. */
  url?: string | undefined;
  /** Where embedded Postgres keeps its data. Without one, it is kept in memory. */
  directory?: string | undefined;
  /** The terms to use. Defaults to MILITARY. */
  vocabulary?: Vocabulary | undefined;
}

export const connect = async ({ url, directory, vocabulary = MILITARY }: ConnectOptions): Promise<Db> =>
  url ? connectPostgres(url, vocabulary) : connectEmbedded(directory, vocabulary);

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
