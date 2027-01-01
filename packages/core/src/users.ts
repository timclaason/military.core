/** People, as the services see them. Disabled people are treated as unknown everywhere they would act. */
import type { Level, Marking } from '@military/domain';
import type { Actor } from './access.ts';
import type { Queryable } from './db.ts';

interface UserRow {
  id: string;
  subject: string;
  display_name: string;
  level: Level;
  caveats: string[];
  is_system_admin: boolean;
  is_security_officer: boolean;
}

export const toActor = (r: UserRow): Actor => ({
  id: r.id,
  subject: r.subject,
  displayName: r.display_name,
  level: r.level,
  caveats: r.caveats,
  isSystemAdmin: r.is_system_admin,
  isSecurityOfficer: r.is_security_officer,
});

/** Disabled people are treated as unknown everywhere they would act. */
export async function findUser(db: Queryable, subject: string): Promise<Actor | undefined> {
  const { rows } = await db.query<UserRow>('select * from users where subject = $1 and disabled_at is null', [subject]);
  return rows[0] && toActor(rows[0]);
}

export async function findUserById(db: Queryable, id: string): Promise<Actor | undefined> {
  const { rows } = await db.query<UserRow>('select * from users where id = $1 and disabled_at is null', [id]);
  return rows[0] && toActor(rows[0]);
}

/**
 * Finds or creates the person a verified identity belongs to, refreshing their name and email. New people get no
 * clearance and no workspaces until an administrator grants them. Returns undefined for a disabled person.
 */
export async function userForIdentity(
  db: Queryable,
  claims: { sub: string; name?: unknown; email?: unknown },
  bootstrap: { subject?: string | undefined; access?: Marking | undefined },
): Promise<{ actor?: Actor; userId: string }> {
  const name = typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : claims.sub;
  const email = typeof claims.email === 'string' ? claims.email : null;
  // The first administrator holds both system roles and their configured access when first created.
  const first = claims.sub === bootstrap.subject;
  const access = first && bootstrap.access ? bootstrap.access : { level: db.vocabulary.lowestMarking.level, caveats: [] };
  if (first && access.caveats.length > 0) {
    await db.query('insert into caveats (name) select unnest($1::text[]) on conflict do nothing', [access.caveats]);
  }
  const { rows } = await db.query<UserRow & { disabled_at: Date | null }>(
    `insert into users (subject, display_name, email, is_system_admin, is_security_officer, level, caveats) values ($1, $2, $3, $4, $4, $5, $6)
     on conflict (subject) do update set display_name = excluded.display_name, email = coalesce(excluded.email, users.email)
     returning *`,
    [claims.sub, name, email, first, access.level, access.caveats],
  );
  const row = rows[0]!;
  return { userId: row.id, ...(row.disabled_at ? {} : { actor: toActor(row) }) };
}
