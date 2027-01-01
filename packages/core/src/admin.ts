/** People, their access and the list of caveats. See "Who administers what" in docs/sign-in-and-admin.md. */
import { type Level, CAVEAT_NAME } from '@military/domain';
import { type Actor, type Role, requireSystemAdmin } from './access.ts';
import { audit } from './audit.ts';
import type { Db, Queryable } from './db.ts';
import { conflict, forbidden, invalid, notFound } from './errors.ts';
import { endUserSessions } from './sessions.ts';

export function requireSecurityOfficer(actor: Actor): void {
  if (!actor.isSecurityOfficer) throw forbidden('This needs a security officer');
}

/** Whether the actor administers anything, and so may search the directory of people. */
async function administersSomething(db: Queryable, actor: Actor): Promise<boolean> {
  if (actor.isSystemAdmin || actor.isSecurityOfficer) return true;
  const { rows } = await db.query(`select 1 from memberships where user_id = $1 and role = 'admin' limit 1`, [actor.id]);
  return rows.length > 0;
}

export type PeopleFilter = 'all' | 'waiting' | 'disabled';

/** Everyone, for system administrators and security officers, with what they need to manage access. */
export async function listPeople(db: Db, actor: Actor, input: { q?: string | undefined; filter?: PeopleFilter | undefined }) {
  if (!actor.isSystemAdmin && !actor.isSecurityOfficer) throw forbidden('This needs a system administrator or a security officer');
  const filter = input.filter ?? 'all';
  const { rows } = await db.query<{
    id: string; subject: string; display_name: string; email: string | null; level: Level; caveats: string[];
    is_system_admin: boolean; is_security_officer: boolean; disabled_at: Date | null; last_sign_in_at: Date | null;
    sessions: number; workspaces: { id: string; name: string; role: Role }[] | null;
  }>(
    `select u.id, u.subject, u.display_name, u.email, u.level, u.caveats, u.is_system_admin, u.is_security_officer,
       u.disabled_at, u.last_sign_in_at,
       (select count(*)::int from sessions s where s.user_id = u.id and s.ended_at is null
          and s.idle_expires_at > now() and s.expires_at > now()) as sessions,
       (select json_agg(json_build_object('id', w.id, 'name', w.name, 'role', m.role) order by w.name)
          from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = u.id) as workspaces
     from users u
     where ($1::text is null or u.display_name ilike $1 or u.subject ilike $1 or u.email ilike $1)
       and case $2::text
         when 'disabled' then u.disabled_at is not null
         when 'waiting' then u.disabled_at is null and not exists (select 1 from memberships m where m.user_id = u.id)
         else true end
     order by u.display_name, u.subject
     limit 500`,
    [input.q?.trim() ? `%${input.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null, filter],
  );
  return rows.map((r) => ({
    id: r.id,
    subject: r.subject,
    displayName: r.display_name,
    email: r.email,
    level: r.level,
    caveats: r.caveats,
    isSystemAdmin: r.is_system_admin,
    isSecurityOfficer: r.is_security_officer,
    disabled: r.disabled_at !== null,
    lastSignInAt: r.last_sign_in_at,
    openSessions: r.sessions,
    workspaces: r.workspaces ?? [],
  }));
}

/** Names and IDs only, so workspace admins can find people to add without seeing their clearance. */
export async function directory(db: Db, actor: Actor, q: string, includeDisabled = false) {
  if (!(await administersSomething(db, actor))) throw forbidden('This needs an administrator');
  const text = q.trim();
  if (text.length < 2) return [];
  const { rows } = await db.query<{ subject: string; displayName: string }>(
    `select subject, display_name as "displayName" from users
     where ($2 or disabled_at is null) and (display_name ilike $1 or subject ilike $1 or email ilike $1)
     order by display_name limit 20`,
    [`%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, includeDisabled],
  );
  return rows;
}

async function target(tx: Queryable, actor: Actor, userId: string) {
  if (userId === actor.id) throw invalid('You cannot change your own access');
  const { rows } = await tx.query<{ level: Level; caveats: string[]; is_system_admin: boolean; is_security_officer: boolean }>(
    'select level, caveats, is_system_admin, is_security_officer from users where id = $1 for update',
    [userId],
  );
  if (!rows[0]) throw notFound('User');
  return rows[0];
}

/**
 * Sets someone's clearance and caveats. Only a security officer, never for themselves, and never granting a level or
 * caveat they do not hold. Taking access away is always allowed.
 */
export async function setClearance(db: Db, actor: Actor, userId: string, input: { level: Level; caveats: string[]; reason: string }) {
  requireSecurityOfficer(actor);
  const caveats = [...new Set(input.caveats)].sort();
  await db.tx(async (tx) => {
    const current = await target(tx, actor, userId);
    const { levelNames } = db.vocabulary;
    if (!db.vocabulary.isLevel(input.level)) throw invalid(`"${input.level}" is not a level`);
    const raised = levelNames.indexOf(input.level) > levelNames.indexOf(current.level);
    if (raised && !db.vocabulary.canAccess(actor, { level: input.level, caveats: [] })) throw forbidden('You cannot grant a level above your own');
    const added = caveats.filter((c) => !current.caveats.includes(c));
    const lacking = added.filter((c) => !actor.caveats.includes(c));
    if (lacking.length > 0) throw forbidden(`You cannot grant a caveat you do not hold: ${lacking.join(', ')}`);
    if (added.length > 0) {
      const { rows } = await tx.query<{ name: string }>('select name from caveats where name = any($1::text[])', [added]);
      const unknown = added.filter((c) => !rows.some((r) => r.name === c));
      if (unknown.length > 0) throw invalid(`Not in the list of caveats: ${unknown.join(', ')}`);
    }
    await tx.query('update users set level = $2, caveats = $3 where id = $1', [userId, input.level, caveats]);
    await audit(tx, {
      actorId: actor.id,
      action: 'user.clearance_changed',
      resourceType: 'user',
      resourceId: userId,
      detail: { from: { level: current.level, caveats: current.caveats }, to: { level: input.level, caveats }, reason: input.reason },
    });
  });
}

/** Sets someone's system roles. Only a system administrator, never for themselves. */
export async function setRoles(db: Db, actor: Actor, userId: string, input: { isSystemAdmin: boolean; isSecurityOfficer: boolean; reason: string }) {
  requireSystemAdmin(actor);
  await db.tx(async (tx) => {
    const current = await target(tx, actor, userId);
    await tx.query('update users set is_system_admin = $2, is_security_officer = $3 where id = $1', [userId, input.isSystemAdmin, input.isSecurityOfficer]);
    await audit(tx, {
      actorId: actor.id,
      action: 'user.roles_changed',
      resourceType: 'user',
      resourceId: userId,
      detail: {
        from: { isSystemAdmin: current.is_system_admin, isSecurityOfficer: current.is_security_officer },
        to: { isSystemAdmin: input.isSystemAdmin, isSecurityOfficer: input.isSecurityOfficer },
        reason: input.reason,
      },
    });
  });
}

/**
 * Disables or enables a person. Disabling ends their sessions; their records stay, so history still names them.
 * The reason goes in the audit log.
 */
export async function setUserDisabled(db: Db, actor: Actor, userId: string, input: { disabled: boolean; reason: string }) {
  requireSystemAdmin(actor);
  if (userId === actor.id) throw invalid('You cannot disable yourself');
  await db.tx(async (tx) => {
    const { rows } = await tx.query(
      `update users set disabled_at = case when $2 then coalesce(disabled_at, now()) end where id = $1 returning id`,
      [userId, input.disabled],
    );
    if (!rows[0]) throw notFound('User');
    const ended = input.disabled ? await endUserSessions(tx, userId, 'disabled') : 0;
    await audit(tx, {
      actorId: actor.id,
      action: input.disabled ? 'user.disabled' : 'user.enabled',
      resourceType: 'user',
      resourceId: userId,
      detail: { reason: input.reason, sessionsEnded: ended },
    });
  });
}

/** Ends all of someone's sessions, as when a device is lost. They can sign in again. */
export async function endSessions(db: Db, actor: Actor, userId: string, input: { reason: string }): Promise<number> {
  requireSystemAdmin(actor);
  return db.tx(async (tx) => {
    const { rows } = await tx.query('select 1 from users where id = $1', [userId]);
    if (!rows[0]) throw notFound('User');
    const ended = await endUserSessions(tx, userId, 'ended_by_admin');
    await audit(tx, { actorId: actor.id, action: 'session.ended_by_admin', resourceType: 'user', resourceId: userId, detail: { reason: input.reason, sessionsEnded: ended } });
    return ended;
  });
}

/** Where caveats are stored, to tell whether one is in use. */
const HOLDERS = ['users', 'objects', 'object_revisions', 'artifact_versions', 'comments', 'reviews'];

export async function listCaveats(db: Db) {
  const { rows } = await db.query<{ name: string; description: string; inUse: boolean }>(
    `select c.name, c.description, (${HOLDERS.map((t) => `exists (select 1 from ${t} x where c.name = any(x.caveats))`).join(' or ')}) as "inUse"
     from caveats c order by c.name`,
  );
  return rows;
}

export async function addCaveat(db: Db, actor: Actor, input: { name: string; description: string }) {
  requireSecurityOfficer(actor);
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (!CAVEAT_NAME.test(name)) throw invalid('Use capital letters, digits, spaces, commas and hyphens, up to 61 characters');
  await db.tx(async (tx) => {
    const { rows } = await tx.query('insert into caveats (name, description, created_by) values ($1, $2, $3) on conflict do nothing returning name', [
      name, input.description.trim(), actor.id,
    ]);
    if (!rows[0]) throw conflict('That caveat is already in the list');
    await audit(tx, { actorId: actor.id, action: 'caveat.added', resourceType: 'caveat', resourceId: name });
  });
  return { name, description: input.description.trim(), inUse: false };
}

/** Removes a caveat nobody and nothing carries, including in history, so no marking is left pointing at it. */
export async function removeCaveat(db: Db, actor: Actor, name: string) {
  requireSecurityOfficer(actor);
  await db.tx(async (tx) => {
    await tx.query('select 1 from caveats where name = $1 for update', [name]);
    for (const t of HOLDERS) {
      const { rows } = await tx.query(`select 1 from ${t} where $1 = any(caveats) limit 1`, [name]);
      if (rows.length > 0) throw conflict('That caveat is in use, so it cannot be removed');
    }
    const { rows } = await tx.query('delete from caveats where name = $1 returning name', [name]);
    if (!rows[0]) throw notFound('Caveat');
    await audit(tx, { actorId: actor.id, action: 'caveat.removed', resourceType: 'caveat', resourceId: name });
  });
}
