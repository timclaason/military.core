import type { Queryable } from './db.ts';

/** A stored value that the connection's vocabulary does not define. */
export interface UndefinedTerm {
  term: 'level' | 'workspace kind' | 'relationship kind';
  value: string;
  /** Where it is stored, such as `objects`. */
  table: string;
  count: number;
}

const LEVEL_TABLES = ['users', 'objects', 'object_revisions', 'artifact_versions', 'comments', 'reviews'];

/**
 * Finds stored levels, workspace kinds and relationship kinds that the vocabulary lacks. An item with an unknown level
 * can be read by nobody, so a vocabulary must not drop a level that is in use; rename one with a migration instead.
 */
export async function undefinedTerms(db: Queryable): Promise<UndefinedTerm[]> {
  const v = db.vocabulary;
  const found: UndefinedTerm[] = [];
  const check = async (term: UndefinedTerm['term'], table: string, column: string, known: readonly string[]) => {
    const { rows } = await db.query<{ value: string; count: number }>(
      `select ${column} as value, count(*)::int as count from ${table} where not (${column} = any($1::text[])) group by ${column} order by ${column}`,
      [known],
    );
    for (const r of rows) found.push({ term, value: r.value, table, count: r.count });
  };
  for (const table of LEVEL_TABLES) await check('level', table, 'level', v.levelNames);
  await check('workspace kind', 'workspaces', 'kind', v.workspaceKinds.map((k) => k.key));
  await check('relationship kind', 'relationships', 'kind', v.relationships.map((r) => r.key));
  return found;
}

/** Throws if the database holds terms the vocabulary lacks; see `undefinedTerms`. */
export async function requireDefinedTerms(db: Queryable): Promise<void> {
  const found = await undefinedTerms(db);
  if (found.length === 0) return;
  const lines = found.map((f) => `  - ${f.term} "${f.value}" in ${f.table} (${f.count})`);
  throw new Error(`The database holds terms that the vocabulary does not define:\n${lines.join('\n')}`);
}
