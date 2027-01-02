/**
 * Who a plan is shared with, and the groups people share with. A plan is shared with people, groups and workspaces
 * in its organisation, the top-level workspace above it; each entry gives a role. Through a workspace, members get at
 * most their own workspace role. Sharing never lifts a marking: people still see only what their clearance allows.
 */
import { type Actor, type Role, planRole, plansSharedWith, requireManaged } from './access.ts';
import { audit } from './audit.ts';
import type { Db, Queryable } from './db.ts';
import { conflict, forbidden, invalid, notFound } from './errors.ts';
import { planState } from './plans.ts';

export type GranteeKind = 'user' | 'group' | 'workspace';

async function orgOf(db: Queryable, workspaceId: string): Promise<string> {
  const { rows } = await db.query<{ org: string }>('select workspace_org($1) as org', [workspaceId]);
  if (!rows[0]?.org) throw notFound('Workspace');
  return rows[0].org;
}

/** The plan's sharing list, the people it reaches, and the actor's own role. Anyone who can see the plan may read it. */
export async function getSharing(db: Db, actor: Actor, planId: string) {
  const { plan } = await planState(db, actor, planId);
  const role = (await planRole(db, actor, planId)) ?? 'viewer';
  const { rows: grants } = await db.query<{ id: string; kind: GranteeKind; granteeId: string; name: string; detail: string | null; role: Role }>(
    `select g.id, case when g.user_id is not null then 'user' when g.group_id is not null then 'group' else 'workspace' end as kind,
       coalesce(g.user_id, g.group_id, g.workspace_id) as "granteeId",
       coalesce(u.display_name, gr.name, w.name) as name,
       case when g.user_id is not null then u.subject when g.workspace_id is not null then 'each member up to their own role' end as detail,
       g.role
     from plan_grants g
     left join users u on u.id = g.user_id
     left join groups gr on gr.id = g.group_id
     left join workspaces w on w.id = g.workspace_id
     where g.plan_id = $1
     order by case when g.user_id is not null then 2 when g.group_id is not null then 1 else 0 end, 4`,
    [planId],
  );
  const { rows: people } = await db.query<{ userId: string; subject: string; displayName: string; rank: number }>(
    `select u.id as "userId", u.subject, u.display_name as "displayName", plan_role($1, u.id) as rank
     from users u where u.disabled_at is null and plan_role($1, u.id) > 0 order by u.display_name`,
    [planId],
  );
  const ranked: Role[] = ['viewer', 'editor', 'admin'];
  return {
    planId: plan.id,
    role,
    grants,
    people: people.map((p) => ({ userId: p.userId, subject: p.subject, displayName: p.displayName, role: ranked[p.rank - 1]! })),
  };
}

async function requireManager(db: Queryable, actor: Actor, planId: string) {
  const state = await planState(db, actor, planId);
  if ((await planRole(db, actor, planId)) !== 'admin') throw forbidden('Only people who manage the plan change who it is shared with');
  return state.plan;
}

/** Shares the plan with someone, changes their role, or with `role: null` stops sharing with them. */
export async function setGrant(
  db: Db,
  actor: Actor,
  planId: string,
  input: { user?: string | undefined; group?: string | undefined; workspace?: string | undefined; role: Role | null },
): Promise<void> {
  await db.tx(async (tx) => {
    // One change to a plan's sharing at a time, so two people cannot each remove the other as its last manager.
    await tx.query('select pg_advisory_xact_lock(4)');
    const plan = await requireManager(tx, actor, planId);
    const org = await orgOf(tx, plan.workspaceId);
    let column: 'user_id' | 'group_id' | 'workspace_id';
    let id: string;
    if (input.user !== undefined) {
      // Anyone in a workspace of the organisation, including those not in the plan's own workspace.
      const { rows } = await tx.query<{ id: string }>(
        `select u.id from users u where u.subject = $1 and u.disabled_at is null
           and exists (select 1 from memberships m where m.user_id = u.id and workspace_org(m.workspace_id) = $2)`,
        [input.user, org],
      );
      if (!rows[0]) throw invalid('Plans can be shared only with people in their organisation');
      [column, id] = ['user_id', rows[0].id];
    } else if (input.group !== undefined) {
      const { rows } = await tx.query<{ id: string }>('select id from groups where id = $1 and org_id = $2', [input.group, org]);
      if (!rows[0]) throw invalid('Plans can be shared only with groups in their organisation');
      [column, id] = ['group_id', rows[0].id];
    } else if (input.workspace !== undefined) {
      const { rows } = await tx.query<{ id: string }>('select id from workspaces where id = $1 and workspace_org(id) = $2', [input.workspace, org]);
      if (!rows[0]) throw invalid('Plans can be shared only with workspaces in their organisation');
      [column, id] = ['workspace_id', rows[0].id];
    } else {
      throw invalid('Say who to share the plan with');
    }
    const { rows: before } = await tx.query<{ role: Role }>(`select role from plan_grants where plan_id = $1 and ${column} = $2`, [planId, id]);
    if (input.role === null) {
      if (!before[0]) throw notFound('Sharing');
      await tx.query(`delete from plan_grants where plan_id = $1 and ${column} = $2`, [planId, id]);
    } else {
      await tx.query(
        `insert into plan_grants (plan_id, ${column}, role, created_by) values ($1, $2, $3, $4)
         on conflict (plan_id, ${column}) where ${column} is not null do update set role = excluded.role`,
        [planId, id, input.role, actor.id],
      );
    }
    await requireManaged(tx, [planId]);
    await audit(tx, {
      actorId: actor.id,
      action: 'plan.sharing_changed',
      workspaceId: plan.workspaceId,
      resourceType: 'plan',
      resourceId: planId,
      detail: { [column.replace('_id', '')]: id, from: before[0]?.role ?? null, to: input.role },
    });
  });
}

/** People, groups and workspaces in the plan's organisation that it could be shared with, for its managers. */
export async function shareCandidates(db: Db, actor: Actor, planId: string, q: string) {
  const plan = await requireManager(db, actor, planId);
  const org = await orgOf(db, plan.workspaceId);
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const people = await db.query<{ subject: string; displayName: string }>(
    `select u.subject, u.display_name as "displayName" from users u
     where u.disabled_at is null and (u.display_name ilike $2 or u.subject ilike $2 or u.email ilike $2)
       and exists (select 1 from memberships m where m.user_id = u.id and workspace_org(m.workspace_id) = $1)
     order by u.display_name limit 20`,
    [org, like],
  );
  const groups = await db.query<{ id: string; name: string }>(
    'select id, name from groups where org_id = $1 and name ilike $2 order by name limit 20',
    [org, like],
  );
  const spaces = await db.query<{ id: string; name: string }>(
    'select id, name from workspaces where workspace_org(id) = $1 and name ilike $2 order by name limit 20',
    [org, like],
  );
  return { people: people.rows, groups: groups.rows, workspaces: spaces.rows };
}

// Groups

/** Organisations are the top-level workspaces. Their admins, and system administrators, manage their groups. */
async function requireOrgAdmin(db: Queryable, actor: Actor, orgId: string): Promise<void> {
  const { rows } = await db.query<{ top: boolean; admin: boolean }>(
    `select w.parent_id is null as top,
       exists (select 1 from memberships m where m.workspace_id = w.id and m.user_id = $2 and m.role = 'admin') as admin
     from workspaces w where w.id = $1`,
    [orgId, actor.id],
  );
  if (!rows[0]) throw notFound('Organisation');
  if (!rows[0].top) throw invalid('Groups belong to an organisation, a top-level workspace');
  if (!rows[0].admin && !actor.isSystemAdmin) throw forbidden("Only the organisation's admins manage its groups");
}

/** The organisation's groups and their members, for anyone in it. */
export async function listGroups(db: Db, actor: Actor, orgId: string) {
  const { rows: member } = await db.query(
    `select 1 from memberships m where m.user_id = $2 and workspace_org(m.workspace_id) = $1 limit 1`,
    [orgId, actor.id],
  );
  if (member.length === 0 && !actor.isSystemAdmin) throw notFound('Organisation');
  let canManage = true;
  await requireOrgAdmin(db, actor, orgId).catch(() => (canManage = false));
  const { rows } = await db.query<{ id: string; orgId: string; name: string; members: { subject: string; displayName: string }[] | null }>(
    `select g.id, g.org_id as "orgId", g.name,
       (select json_agg(json_build_object('subject', u.subject, 'displayName', u.display_name) order by u.display_name)
          from group_members gm join users u on u.id = gm.user_id where gm.group_id = g.id) as members
     from groups g where g.org_id = $1 order by g.name`,
    [orgId],
  );
  return rows.map((g) => ({ ...g, members: g.members ?? [], canManage }));
}

export async function createGroup(db: Db, actor: Actor, input: { orgId: string; name: string }) {
  return db.tx(async (tx) => {
    await requireOrgAdmin(tx, actor, input.orgId);
    const { rows } = await tx.query<{ id: string }>(
      'insert into groups (org_id, name, created_by) values ($1, $2, $3) on conflict do nothing returning id',
      [input.orgId, input.name, actor.id],
    );
    if (!rows[0]) throw conflict(`There is already a group called "${input.name}"`);
    await audit(tx, { actorId: actor.id, action: 'group.created', workspaceId: input.orgId, resourceType: 'group', resourceId: rows[0].id, detail: { name: input.name } });
    return { id: rows[0].id, orgId: input.orgId, name: input.name, members: [], canManage: true };
  });
}

async function groupOrg(db: Queryable, groupId: string): Promise<string> {
  const { rows } = await db.query<{ org_id: string }>('select org_id from groups where id = $1', [groupId]);
  if (!rows[0]) throw notFound('Group');
  return rows[0].org_id;
}

/** Adds someone in the organisation to a group, or removes them. Their access to plans changes at once. */
export async function setGroupMember(db: Db, actor: Actor, groupId: string, input: { subject: string; member: boolean }): Promise<void> {
  await db.tx(async (tx) => {
    const org = await groupOrg(tx, groupId);
    await requireOrgAdmin(tx, actor, org);
    const { rows } = await tx.query<{ id: string }>(
      `select u.id from users u where u.subject = $1
         and exists (select 1 from memberships m where m.user_id = u.id and workspace_org(m.workspace_id) = $2)`,
      [input.subject, org],
    );
    if (!rows[0]) throw invalid('Only people in the organisation can be in its groups');
    if (input.member) {
      await tx.query('insert into group_members (group_id, user_id) values ($1, $2) on conflict do nothing', [groupId, rows[0].id]);
    } else {
      const affected = await plansSharedWith(tx, { group: groupId });
      await tx.query('delete from group_members where group_id = $1 and user_id = $2', [groupId, rows[0].id]);
      await requireManaged(tx, affected);
    }
    await audit(tx, {
      actorId: actor.id,
      action: input.member ? 'group.member_added' : 'group.member_removed',
      workspaceId: org,
      resourceType: 'group',
      resourceId: groupId,
      detail: { user: rows[0].id },
    });
  });
}

/** Deletes a group. Plans shared with it are no longer shared with its members through it. */
export async function deleteGroup(db: Db, actor: Actor, groupId: string): Promise<void> {
  await db.tx(async (tx) => {
    const org = await groupOrg(tx, groupId);
    await requireOrgAdmin(tx, actor, org);
    const affected = await plansSharedWith(tx, { group: groupId });
    await tx.query('delete from groups where id = $1', [groupId]);
    await requireManaged(tx, affected);
    await audit(tx, { actorId: actor.id, action: 'group.deleted', workspaceId: org, resourceType: 'group', resourceId: groupId });
  });
}
