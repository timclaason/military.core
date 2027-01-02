import { type Marking, type WorkspaceRole, hasRole } from '@military/domain';
import type { Queryable } from './db.ts';
import { conflict, forbidden, invalid, notFound } from './errors.ts';

export interface Actor extends Marking {
  id: string;
  subject: string;
  displayName: string;
  isSystemAdmin: boolean;
  /** Grants clearance and caveats, up to their own. */
  isSecurityOfficer: boolean;
}

export type Role = WorkspaceRole;

/**
 * SQL condition for "this person may see this item, clearance aside": through its home plan's sharing list, or for
 * an item in no plan, as a member of its workspace.
 */
export const canSee = (alias: string, person: string): string =>
  `case when ${alias}.plan_id is null
     then exists (select 1 from memberships vm where vm.workspace_id = ${alias}.workspace_id and vm.user_id = ${person})
     else plan_role(${alias}.plan_id, ${person}) > 0 end`;

/** Membership is explicit per workspace. It is not inherited from parents, and system admins get no bypass. */
export async function requireRole(db: Queryable, actor: Actor, workspaceId: string, minimum: Role): Promise<Role> {
  const { rows } = await db.query<{ role: Role }>(
    'select role from memberships where workspace_id = $1 and user_id = $2',
    [workspaceId, actor.id],
  );
  const role = rows[0]?.role;
  if (!role) throw notFound('Workspace');
  if (!hasRole(role, minimum)) throw forbidden(`This needs the ${minimum} role in the workspace`);
  return role;
}

const RANKED: Role[] = ['viewer', 'editor', 'admin'];
const fromRank = (rank: number): Role | null => RANKED[rank - 1] ?? null;

/** The actor's role in a plan from its sharing list, or null if it is not shared with them. */
export async function planRole(db: Queryable, actor: Actor, planId: string): Promise<Role | null> {
  const { rows } = await db.query<{ rank: number }>('select plan_role($1, $2) as rank', [planId, actor.id]);
  return fromRank(rows[0]?.rank ?? 0);
}

/** The actor's role for an item: from its home plan if it has one, otherwise from its workspace. */
export async function itemRole(db: Queryable, actor: Actor, item: { workspaceId: string; planId: string | null }): Promise<Role | null> {
  if (item.planId) return planRole(db, actor, item.planId);
  const { rows } = await db.query<{ role: Role }>('select role from memberships where workspace_id = $1 and user_id = $2', [item.workspaceId, actor.id]);
  return rows[0]?.role ?? null;
}

/** Requires a role for an item the actor can already see. Who may change an item follows who may see it. */
export async function requireItemRole(db: Queryable, actor: Actor, item: { workspaceId: string; planId: string | null }, minimum: Role): Promise<Role> {
  const role = await itemRole(db, actor, item);
  if (!role) throw notFound('Item');
  if (!hasRole(role, minimum)) throw forbidden(`This needs the ${minimum} role ${item.planId ? 'in the plan' : 'in the workspace'}`);
  return role;
}

/**
 * Requires that the actor can work in a workspace: as a member, or through a plan in it that is shared with them.
 * For what a workspace defines, such as its item types and processes.
 */
export async function requireWorkspaceAccess(db: Queryable, actor: Actor, workspaceId: string): Promise<void> {
  const { rows } = await db.query(
    `select 1 where exists (select 1 from memberships where workspace_id = $1 and user_id = $2)
       or exists (select 1 from objects o where o.workspace_id = $1 and o.type_key = 'plan' and o.deleted_at is null and plan_role(o.id, $2) > 0)`,
    [workspaceId, actor.id],
  );
  if (rows.length === 0) throw notFound('Workspace');
}

export function requireSystemAdmin(actor: Actor): void {
  if (!actor.isSystemAdmin) throw forbidden('This needs a system administrator');
}

export function requireMarkingAccess(db: Queryable, actor: Actor, marking: Marking): void {
  if (!db.vocabulary.isLevel(marking.level)) throw invalid(`"${marking.level}" is not a level`);
  if (!db.vocabulary.canAccess(actor, marking)) throw forbidden('You cannot apply a marking above your own access');
}

/**
 * SQL condition for "this actor may see this object". Every query that returns objects, or anything
 * derived from them, must include it. Appends its parameters to `params`.
 */
export function visible(db: Queryable, actor: Actor, alias: string, params: unknown[]): string {
  const start = params.length;
  params.push(db.vocabulary.levelsUpTo(actor.level), actor.caveats, actor.id);
  return `(${alias}.deleted_at is null
    and ${alias}.level = any($${start + 1}::text[])
    and ${alias}.caveats <@ $${start + 2}::text[]
    and ${canSee(alias, `$${start + 3}::uuid`)})`;
}

/**
 * Refuses a change, inside its transaction, that would leave a plan with no one who can manage it. Changes to
 * groups and workspace memberships call it for the plans shared through them.
 */
export async function requireManaged(db: Queryable, planIds: string[]): Promise<void> {
  const { rows } = await db.query<{ title: string }>(
    `select o.title from objects o where o.id = any($1::uuid[]) and o.deleted_at is null
       and not exists (select 1 from users u where u.disabled_at is null and plan_role(o.id, u.id) = 3)
     limit 1`,
    [planIds],
  );
  if (rows[0]) throw conflict(`No one would be left to manage the plan "${rows[0].title}". Share it with someone else first.`);
}

/** The plans shared through a group or a workspace. */
export async function plansSharedWith(db: Queryable, grantee: { group: string } | { workspace: string }): Promise<string[]> {
  const [column, id] = 'group' in grantee ? ['group_id', grantee.group] : ['workspace_id', grantee.workspace];
  const { rows } = await db.query<{ plan_id: string }>(`select plan_id from plan_grants where ${column} = $1`, [id]);
  return rows.map((r) => r.plan_id);
}
