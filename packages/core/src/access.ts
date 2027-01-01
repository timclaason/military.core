import { type Marking, type WorkspaceRole, hasRole } from '@military/domain';
import type { Queryable } from './db.ts';
import { forbidden, invalid, notFound } from './errors.ts';

export interface Actor extends Marking {
  id: string;
  subject: string;
  displayName: string;
  isSystemAdmin: boolean;
  /** Grants clearance and caveats, up to their own. */
  isSecurityOfficer: boolean;
}

export type Role = WorkspaceRole;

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
    and exists (select 1 from memberships vm
                where vm.workspace_id = ${alias}.workspace_id and vm.user_id = $${start + 3}::uuid))`;
}
