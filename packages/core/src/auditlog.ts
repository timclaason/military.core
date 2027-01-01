/**
 * Reading the audit log. A system administrator reads all of it; a workspace admin reads the events of the workspaces
 * they administer, and none of the deployment-wide events such as sign-ins and clearance changes.
 *
 * Events hold IDs, never titles. Titles are looked up as the log is read, and only for items the reader can see.
 */
import { type Actor, visible } from './access.ts';
import type { Db } from './db.ts';
import { forbidden, notFound } from './errors.ts';

export interface AuditQuery {
  workspaceId?: string | undefined;
  /** The subject of a person who did something or had something done to them. */
  person?: string | undefined;
  action?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  before?: number | undefined;
  limit: number;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The workspaces whose events the actor may read, or null for every event. */
async function scope(db: Db, actor: Actor, workspaceId: string | undefined): Promise<string[] | null> {
  if (actor.isSystemAdmin) {
    if (workspaceId && !(await db.query('select 1 from workspaces where id = $1', [workspaceId])).rows[0]) throw notFound('Workspace');
    return workspaceId ? [workspaceId] : null;
  }
  const { rows } = await db.query<{ id: string }>(`select workspace_id as id from memberships where user_id = $1 and role = 'admin'`, [actor.id]);
  if (rows.length === 0) throw forbidden('Reading the audit log needs a system administrator or a workspace admin');
  const ids = rows.map((r) => r.id);
  if (workspaceId) {
    if (!ids.includes(workspaceId)) throw notFound('Workspace');
    return [workspaceId];
  }
  return ids;
}

export async function readAudit(db: Db, actor: Actor, query: AuditQuery) {
  const workspaces = await scope(db, actor, query.workspaceId);
  let personId: string | null = null;
  if (query.person) {
    const { rows } = await db.query<{ id: string }>('select id from users where subject = $1', [query.person]);
    if (!rows[0]) return { events: [], titles: {}, people: {} };
    personId = rows[0].id;
  }
  const { rows } = await db.query<{
    id: string; at: Date; action: string; workspace_id: string | null; workspace_name: string | null;
    resource_type: string; resource_id: string; detail: string; actor_subject: string | null; actor_name: string | null;
  }>(
    `select a.id, a.at, a.action, a.workspace_id, w.name as workspace_name, a.resource_type, a.resource_id, a.detail,
       u.subject as actor_subject, u.display_name as actor_name
     from audit_events a
       left join users u on u.id = a.actor_id
       left join workspaces w on w.id = a.workspace_id
     where ($1::uuid[] is null or a.workspace_id = any($1::uuid[]))
       and ($2::uuid is null or a.actor_id = $2::uuid or (a.resource_type = 'user' and a.resource_id = $2::text))
       and ($3::text is null or a.action = $3)
       and ($4::timestamptz is null or a.at >= $4::timestamptz)
       and ($5::timestamptz is null or a.at < $5::timestamptz)
       and ($6::bigint is null or a.id < $6::bigint)
     order by a.id desc limit $7`,
    [workspaces, personId, query.action ?? null, query.from ?? null, query.to ?? null, query.before ?? null, query.limit],
  );
  const events = rows.map((r) => ({
    id: Number(r.id),
    at: r.at,
    actor: r.actor_subject ? { subject: r.actor_subject, displayName: r.actor_name! } : null,
    action: r.action,
    workspace: r.workspace_id ? { id: r.workspace_id, name: r.workspace_name } : null,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    detail: JSON.parse(r.detail) as Record<string, unknown>,
  }));

  // Items and people named by an event, directly or in its detail, such as the item a review was about or the person
  // given a plan role. An ID in the detail may be either, so it is looked up as both.
  const mentioned = new Set<string>();
  const people = new Set<string>();
  for (const e of events) {
    if (e.resourceType === 'user') people.add(e.resourceId);
    else if (ID.test(e.resourceId) && e.resourceType !== 'workspace') mentioned.add(e.resourceId);
    for (const value of Object.values(e.detail)) {
      if (typeof value === 'string' && ID.test(value)) {
        mentioned.add(value);
        people.add(value);
      }
    }
  }
  const titles: Record<string, { title: string; type: string }> = {};
  if (mentioned.size > 0) {
    const params: unknown[] = [[...mentioned]];
    const found = await db.query<{ id: string; title: string; type: string }>(
      `select o.id, o.title, o.type_key as type from objects o where o.id = any($1::uuid[]) and ${visible(db, actor, 'o', params)}`,
      params,
    );
    for (const o of found.rows) titles[o.id] = { title: o.title, type: o.type };
  }
  const names: Record<string, string> = {};
  const ids = [...people].filter((p) => ID.test(p));
  if (ids.length > 0) {
    const found = await db.query<{ id: string; name: string }>('select id, display_name as name from users where id = any($1::uuid[])', [ids]);
    for (const u of found.rows) names[u.id] = u.name;
  }
  return { events, titles, people: names };
}

/** The actions that occur in the events the actor may read, for the filter. */
export async function auditActions(db: Db, actor: Actor): Promise<string[]> {
  const workspaces = await scope(db, actor, undefined);
  const { rows } = await db.query<{ action: string }>(
    'select distinct action from audit_events where $1::uuid[] is null or workspace_id = any($1::uuid[]) order by action',
    [workspaces],
  );
  return rows.map((r) => r.action);
}
