import { type FieldDef, type ObjectType, type WorkspaceKind, schemaEvolutionProblems } from '@military/domain';
import { type Actor, type Role, plansSharedWith, requireManaged, requireRole, requireSystemAdmin, requireWorkspaceAccess } from './access.ts';
import { audit } from './audit.ts';
import { toActor } from './users.ts';
import type { Db, Queryable } from './db.ts';
import { conflict, forbidden, invalid, notFound } from './errors.ts';

export async function listUsers(db: Db, actor: Actor) {
  requireSystemAdmin(actor);
  const { rows } = await db.query<Parameters<typeof toActor>[0]>('select * from users order by display_name');
  return rows.map(toActor);
}

/**
 * The workspaces the actor works in: those they are a member of, and those holding a plan shared with them, where
 * their role is null and they see only what is shared.
 */
export async function listWorkspaces(db: Db, actor: Actor) {
  const { rows } = await db.query<{ id: string; parentId: string | null; name: string; kind: WorkspaceKind; role: Role | null; allowSelfApproval: boolean }>(
    `select w.id, p.workspace_id as "parentId", w.name, w.kind, m.role, w.allow_self_approval as "allowSelfApproval"
     from workspaces w
     left join memberships m on m.workspace_id = w.id and m.user_id = $1
     -- A parent the caller does not belong to is not disclosed.
     left join memberships p on p.workspace_id = w.parent_id and p.user_id = $1
     where m.role is not null
        or exists (select 1 from objects o where o.workspace_id = w.id and o.type_key = 'plan' and o.deleted_at is null and plan_role(o.id, $1) > 0)
     order by w.name`,
    [actor.id],
  );
  return rows;
}

/**
 * The workspaces the actor administers, for the Workspaces screen: every workspace for a system administrator, who
 * can name admins but sees no content; otherwise those where they are an admin.
 */
export async function adminWorkspaces(db: Db, actor: Actor) {
  const { rows } = await db.query<{
    id: string; parentId: string | null; name: string; kind: WorkspaceKind; allowSelfApproval: boolean; role: Role | null;
    members: number; admins: { subject: string; displayName: string }[] | null;
  }>(
    `select w.id, w.parent_id as "parentId", w.name, w.kind, w.allow_self_approval as "allowSelfApproval", m.role,
       (select count(*)::int from memberships x where x.workspace_id = w.id) as members,
       (select json_agg(json_build_object('subject', u.subject, 'displayName', u.display_name) order by u.display_name)
          from memberships x join users u on u.id = x.user_id where x.workspace_id = w.id and x.role = 'admin') as admins
     from workspaces w left join memberships m on m.workspace_id = w.id and m.user_id = $1
     where $2 or m.role = 'admin'
     order by w.name`,
    [actor.id, actor.isSystemAdmin],
  );
  const shown = new Set(rows.map((r) => r.id));
  // A parent outside what the actor administers is not named.
  return rows.map((r) => ({ ...r, parentId: r.parentId && shown.has(r.parentId) ? r.parentId : null, admins: r.admins ?? [] }));
}

export async function setWorkspaceSettings(db: Db, actor: Actor, workspaceId: string, input: { allowSelfApproval: boolean }) {
  await db.tx(async (tx) => {
    await requireRole(tx, actor, workspaceId, 'admin');
    await tx.query('update workspaces set allow_self_approval = $2 where id = $1', [workspaceId, input.allowSelfApproval]);
    await audit(tx, {
      actorId: actor.id,
      action: 'workspace.settings',
      workspaceId,
      resourceType: 'workspace',
      resourceId: workspaceId,
      detail: input,
    });
  });
}

export async function createWorkspace(
  db: Db,
  actor: Actor,
  input: { name: string; kind: WorkspaceKind; parentId?: string | undefined },
) {
  if (input.parentId) await requireRole(db, actor, input.parentId, 'admin');
  else requireSystemAdmin(actor);
  if (!db.vocabulary.workspaceKind(input.kind)) throw invalid(`Unknown workspace kind "${input.kind}"`);
  return db.tx(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      'insert into workspaces (parent_id, name, kind) values ($1, $2, $3) returning id',
      [input.parentId ?? null, input.name, input.kind],
    );
    const id = rows[0]!.id;
    await tx.query("insert into memberships (workspace_id, user_id, role) values ($1, $2, 'admin')", [id, actor.id]);
    await audit(tx, {
      actorId: actor.id,
      action: 'workspace.created',
      workspaceId: id,
      resourceType: 'workspace',
      resourceId: id,
    });
    return { id, parentId: input.parentId ?? null, name: input.name, kind: input.kind, role: 'admin' as Role, allowSelfApproval: false };
  });
}

export async function listMembers(db: Db, actor: Actor, workspaceId: string) {
  await requireRole(db, actor, workspaceId, 'viewer');
  const { rows } = await db.query<{ userId: string; subject: string; displayName: string; role: Role }>(
    `select u.id as "userId", u.subject, u.display_name as "displayName", m.role
     from memberships m join users u on u.id = m.user_id where m.workspace_id = $1 order by u.display_name`,
    [workspaceId],
  );
  return rows;
}

/** Sets a member's role, or removes the member when `role` is null. */
export async function setMember(db: Db, actor: Actor, workspaceId: string, subject: string, role: Role | null) {
  await db.tx(async (tx) => {
    // Serializes membership changes, so two admins cannot remove each other at the same time.
    const { rows: found } = await tx.query('select 1 from workspaces where id = $1 for update', [workspaceId]);
    const { rows } = await tx.query<{ id: string }>('select id from users where subject = $1', [subject]);
    const userId = rows[0]?.id;
    const own = await tx.query<{ role: Role }>('select role from memberships where workspace_id = $1 and user_id = $2', [workspaceId, actor.id]);
    if (own.rows[0]?.role !== 'admin') {
      // A system administrator can name a workspace's admins, so one whose admins have all left can be recovered,
      // but cannot make themselves a member: someone else must name them.
      if (!actor.isSystemAdmin || !found[0]) throw notFound('Workspace');
      if (role !== 'admin') throw forbidden("A system administrator can only name a workspace's admins");
      if (userId === actor.id) throw forbidden('Someone else must name you');
    }
    if (!userId) throw notFound('User');
    if (role) {
      await tx.query(
        `insert into memberships (workspace_id, user_id, role) values ($1, $2, $3)
         on conflict (workspace_id, user_id) do update set role = excluded.role`,
        [workspaceId, userId, role],
      );
    } else {
      await tx.query('delete from memberships where workspace_id = $1 and user_id = $2', [workspaceId, userId]);
    }
    // Plans shared with the workspace may be managed only through it.
    await requireManaged(tx, await plansSharedWith(tx, { workspace: workspaceId }));
    const admins = await tx.query("select 1 from memberships where workspace_id = $1 and role = 'admin'", [workspaceId]);
    if (admins.rows.length === 0) throw invalid('A workspace needs at least one admin');
    await audit(tx, {
      actorId: actor.id,
      action: role ? 'member.set' : 'member.removed',
      workspaceId,
      resourceType: 'user',
      resourceId: userId,
      detail: role ? { role } : {},
    });
  });
}

const CUSTOM_COLUMNS = 'key, label, fields, version, false as "builtIn"';

export async function listTypes(db: Db, actor: Actor, workspaceId: string): Promise<ObjectType[]> {
  await requireWorkspaceAccess(db, actor, workspaceId);
  return listTypesIn(db, workspaceId);
}

export async function listTypesIn(db: Queryable, workspaceId: string): Promise<ObjectType[]> {
  const { rows } = await db.query<ObjectType>(
    `select ${CUSTOM_COLUMNS} from custom_types where workspace_id = $1 order by label`,
    [workspaceId],
  );
  return [...db.vocabulary.types, ...rows];
}

export async function findType(db: Queryable, workspaceId: string, key: string): Promise<ObjectType> {
  const builtIn = db.vocabulary.type(key);
  if (builtIn) return builtIn;
  const { rows } = await db.query<ObjectType>(
    `select ${CUSTOM_COLUMNS} from custom_types where workspace_id = $1 and key = $2`,
    [workspaceId, key],
  );
  if (!rows[0]) throw invalid(`Unknown type "${key}"`);
  return rows[0];
}

/** Creates a type when `expectedVersion` is 0, otherwise evolves the existing one. */
export async function saveType(
  db: Db,
  actor: Actor,
  workspaceId: string,
  key: string,
  input: { label: string; fields: FieldDef[]; expectedVersion: number },
): Promise<ObjectType> {
  await requireRole(db, actor, workspaceId, 'admin');
  if (db.vocabulary.type(key)) throw conflict('Built-in types cannot be changed');
  return db.tx(async (tx) => {
    const current = (
      await tx.query<ObjectType>(
        `select ${CUSTOM_COLUMNS} from custom_types where workspace_id = $1 and key = $2 for update`,
        [workspaceId, key],
      )
    ).rows[0];
    if ((current?.version ?? 0) !== input.expectedVersion) {
      throw conflict('The type changed since you loaded it', { currentVersion: current?.version ?? 0 });
    }
    const problems = schemaEvolutionProblems(current?.fields ?? [], input.fields);
    if (problems.length > 0) throw invalid('Incompatible schema change', problems);
    const params = [workspaceId, key, input.label, JSON.stringify(input.fields)];
    const { rows } = await tx.query<ObjectType>(
      current
        ? `update custom_types set label = $3, fields = $4::jsonb, version = version + 1
           where workspace_id = $1 and key = $2 returning ${CUSTOM_COLUMNS}`
        : `insert into custom_types (workspace_id, key, label, fields) values ($1, $2, $3, $4::jsonb)
           returning ${CUSTOM_COLUMNS}`,
      params,
    );
    await audit(tx, {
      actorId: actor.id,
      action: 'type.saved',
      workspaceId,
      resourceType: 'type',
      resourceId: key,
      detail: { version: rows[0]!.version },
    });
    return rows[0]!;
  });
}
