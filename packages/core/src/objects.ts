import { initialContent, isArtifact } from '@military/content';
import {
  type Level,
  type Marking,
  type ObjectData,
  validateData,
} from '@military/domain';
import { type Actor, requireItemRole, requireMarkingAccess, requireRole, visible } from './access.ts';
import { audit } from './audit.ts';
import type { Db, Queryable } from './db.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { attachProcess } from './processes.ts';
import { findType } from './workspaces.ts';

interface ObjectRow {
  id: string;
  workspace_id: string;
  type_key: string;
  title: string;
  data: ObjectData;
  level: Level;
  caveats: string[];
  revision: number;
  created_at: Date;
  updated_at: Date;
  plan_id: string | null;
}

export const OBJECT_COLUMNS =
  'o.id, o.workspace_id, o.type_key, o.title, o.data, o.level, o.caveats, o.revision, o.created_at, o.updated_at, o.plan_id';

export const toObject = (r: ObjectRow) => ({
  id: r.id,
  workspaceId: r.workspace_id,
  /** The plan the item belongs to, which decides who may see it; a plan's is its own ID. Null for items in no plan. */
  planId: r.plan_id,
  type: r.type_key,
  title: r.title,
  data: r.data,
  marking: { level: r.level, caveats: r.caveats } satisfies Marking,
  revision: r.revision,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export type PlanObject = ReturnType<typeof toObject>;

export async function getObject(db: Queryable, actor: Actor, id: string, lock = false): Promise<PlanObject> {
  const params: unknown[] = [id];
  const { rows } = await db.query<ObjectRow>(
    `select ${OBJECT_COLUMNS} from objects o where o.id = $1 and ${visible(db, actor, 'o', params)} ${lock ? 'for update of o' : ''}`,
    params,
  );
  if (!rows[0]) throw notFound('Object');
  return toObject(rows[0]);
}

export async function listObjects(
  db: Db,
  actor: Actor,
  filter: { workspaceId?: string | undefined; type?: string | undefined; q?: string | undefined; limit: number; offset: number },
): Promise<PlanObject[]> {
  const params: unknown[] = [];
  const where = [visible(db, actor, 'o', params)];
  const add = (sql: (n: number) => string, value: unknown) => where.push(sql(params.push(value)));
  if (filter.workspaceId) add((n) => `o.workspace_id = $${n}`, filter.workspaceId);
  if (filter.type) add((n) => `o.type_key = $${n}`, filter.type);
  if (filter.q) add((n) => `o.search @@ websearch_to_tsquery('simple', $${n})`, filter.q);
  params.push(filter.limit, filter.offset);
  const { rows } = await db.query<ObjectRow>(
    `select ${OBJECT_COLUMNS} from objects o where ${where.join(' and ')}
     order by o.type_key, o.title, o.id limit $${params.length - 1} offset $${params.length}`,
    params,
  );
  return rows.map(toObject);
}

async function validated(db: Queryable, workspaceId: string, type: string, input: ObjectData): Promise<ObjectData> {
  const { data, issues } = validateData((await findType(db, workspaceId, type)).fields, input);
  if (issues.length > 0) throw invalid('Some fields are not valid', issues);
  return data;
}

async function recordRevision(tx: Queryable, actor: Actor, object: PlanObject, note?: string): Promise<void> {
  await tx.query(
    `insert into object_revisions (object_id, revision, title, data, level, caveats, author_id, note)
     values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)`,
    [
      object.id,
      object.revision,
      object.title,
      JSON.stringify(object.data),
      object.marking.level,
      object.marking.caveats,
      actor.id,
      note ?? null,
    ],
  );
}

interface NewObject {
  workspaceId: string;
  type: string;
  title: string;
  data: ObjectData;
  marking: Marking;
  /** The planning process a plan follows; the default when omitted. Only for plans. */
  process?: string | undefined;
  /** Who a new plan is shared with: only its creator (the default), or its workspace's members. Only for plans. */
  sharing?: 'private' | 'workspace' | undefined;
  /** The plan the item belongs to. Not for plans. */
  planId?: string | undefined;
}

export const createObject = (db: Db, actor: Actor, input: NewObject): Promise<PlanObject> =>
  db.tx((tx) => createObjectIn(tx, actor, input));

/** `content` applies to documents and spreadsheets, which start blank without it. */
export async function createObjectIn(tx: Queryable, actor: Actor, input: NewObject, content?: Uint8Array): Promise<PlanObject> {
  const isPlan = input.type === 'plan';
  if (!isPlan && (input.process !== undefined || input.sharing !== undefined)) throw invalid('Only plans follow a process and choose their sharing');
  if (isPlan && input.planId) throw invalid('A plan cannot belong to another plan');
  if (input.planId) {
    // Whoever may edit a plan may add items to it, whether or not they are a member of its workspace.
    const plan = await getObject(tx, actor, input.planId);
    if (plan.type !== 'plan') throw invalid('Items can belong only to a plan');
    if (plan.workspaceId !== input.workspaceId) throw invalid("An item belongs to its plan's workspace");
    await requireItemRole(tx, actor, plan, 'editor');
  } else {
    await requireRole(tx, actor, input.workspaceId, 'editor');
  }
  requireMarkingAccess(tx, actor, input.marking);
  const data = await validated(tx, input.workspaceId, input.type, input.data);
  const { rows } = await tx.query<ObjectRow>(
    `insert into objects as o (workspace_id, type_key, title, data, level, caveats, created_by, plan_id)
     values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8) returning ${OBJECT_COLUMNS}`,
    [input.workspaceId, input.type, input.title, JSON.stringify(data), input.marking.level, input.marking.caveats, actor.id, input.planId ?? null],
  );
  if (isPlan) {
    // A plan belongs to itself, so the same rule decides who sees it and its items.
    const { rows: own } = await tx.query<ObjectRow>(`update objects o set plan_id = id where id = $1 returning ${OBJECT_COLUMNS}`, [rows[0]!.id]);
    rows[0] = own[0]!;
  }
  const object = toObject(rows[0]!);
  await recordRevision(tx, actor, object);
  if (isPlan) {
    await attachProcess(tx, object.workspaceId, object.id, input.process);
    await tx.query(`insert into plan_roles (plan_id, user_id, role, created_by) values ($1, $2, 'owner', $2)`, [object.id, actor.id]);
    await tx.query(`insert into plan_grants (plan_id, user_id, role, created_by) values ($1, $2, 'admin', $2)`, [object.id, actor.id]);
    if (input.sharing === 'workspace') {
      await tx.query(`insert into plan_grants (plan_id, workspace_id, role, created_by) values ($1, $2, 'admin', $3)`, [object.id, object.workspaceId, actor.id]);
    }
  }
  if (isArtifact(object.type)) {
    const start = content ?? initialContent(object.type)!;
    await tx.query('insert into artifact_updates (object_id, data) values ($1, $2)', [object.id, Buffer.from(start)]);
  }
  await audit(tx, {
    actorId: actor.id,
    action: 'object.created',
    workspaceId: object.workspaceId,
    resourceType: object.type,
    resourceId: object.id,
    detail: { marking: object.marking },
  });
  return object;
}

export async function lockForEdit(tx: Queryable, actor: Actor, id: string, expectedRevision?: number): Promise<PlanObject> {
  const current = await getObject(tx, actor, id, true);
  await requireItemRole(tx, actor, current, 'editor');
  if (expectedRevision !== undefined && current.revision !== expectedRevision) {
    throw conflict('Someone else changed this since you loaded it', { current });
  }
  return current;
}

export async function saveRevision(
  tx: Queryable,
  actor: Actor,
  current: PlanObject,
  next: { title: string; data: ObjectData; marking: Marking },
  action: string,
  note?: string,
): Promise<PlanObject> {
  const { rows } = await tx.query<ObjectRow>(
    `update objects as o set title = $2, data = $3::jsonb, level = $4, caveats = $5,
       revision = o.revision + 1, updated_at = now()
     where o.id = $1 returning ${OBJECT_COLUMNS}`,
    [current.id, next.title, JSON.stringify(next.data), next.marking.level, next.marking.caveats],
  );
  const object = toObject(rows[0]!);
  await recordRevision(tx, actor, object, note);
  await audit(tx, {
    actorId: actor.id,
    action,
    workspaceId: object.workspaceId,
    resourceType: object.type,
    resourceId: object.id,
    detail: { revision: object.revision, previousMarking: current.marking, marking: object.marking },
  });
  return object;
}

export async function updateObject(
  db: Db,
  actor: Actor,
  id: string,
  input: {
    expectedRevision: number;
    title?: string | undefined;
    data?: ObjectData | undefined;
    marking?: Marking | undefined;
    note?: string | undefined;
  },
): Promise<PlanObject> {
  return db.tx(async (tx) => {
    const current = await lockForEdit(tx, actor, id, input.expectedRevision);
    const marking = input.marking ?? current.marking;
    requireMarkingAccess(tx, actor, marking);
    const downgrade = tx.vocabulary.isDowngrade(current.marking, marking);
    if (downgrade) {
      await requireItemRole(tx, actor, current, 'admin');
      if (!input.note) throw invalid('Lowering a marking needs a note giving the reason');
    }
    const data = input.data ? await validated(tx, current.workspaceId, current.type, input.data) : current.data;
    const next = { title: input.title ?? current.title, data, marking };
    return saveRevision(tx, actor, current, next, downgrade ? 'object.downgraded' : 'object.updated', input.note);
  });
}

export async function deleteObject(db: Db, actor: Actor, id: string, expectedRevision: number): Promise<void> {
  await db.tx(async (tx) => {
    const current = await lockForEdit(tx, actor, id, expectedRevision);
    await tx.query('update objects set deleted_at = now() where id = $1', [id]);
    await audit(tx, {
      actorId: actor.id,
      action: 'object.deleted',
      workspaceId: current.workspaceId,
      resourceType: current.type,
      resourceId: id,
    });
  });
}

interface RevisionRow {
  revision: number;
  title: string;
  data: ObjectData;
  level: Level;
  caveats: string[];
  created_at: Date;
  note: string | null;
  author: string;
}

/** Omits revisions marked above the reader's access, even when the current object is readable. */
export async function listRevisions(db: Queryable, actor: Actor, id: string, revision?: number) {
  await getObject(db, actor, id);
  const { rows } = await db.query<RevisionRow>(
    `select r.revision, r.title, r.data, r.level, r.caveats, r.created_at, r.note, u.display_name as author
     from object_revisions r join users u on u.id = r.author_id
     where r.object_id = $1 and r.level = any($2::text[]) and r.caveats <@ $3::text[]
       and ($4::int is null or r.revision = $4::int)
     order by r.revision desc`,
    [id, db.vocabulary.levelsUpTo(actor.level), actor.caveats, revision ?? null],
  );
  return rows.map((r) => ({
    revision: r.revision,
    title: r.title,
    data: r.data,
    marking: { level: r.level, caveats: r.caveats } satisfies Marking,
    author: r.author,
    createdAt: r.created_at,
    note: r.note,
  }));
}

export async function restoreRevision(
  db: Db,
  actor: Actor,
  id: string,
  input: { revision: number; expectedRevision: number },
): Promise<PlanObject> {
  return db.tx(async (tx) => {
    const current = await lockForEdit(tx, actor, id, input.expectedRevision);
    const [old] = await listRevisions(tx, actor, id, input.revision);
    if (!old) throw notFound('Revision');
    const next = {
      title: old.title,
      data: await validated(tx, current.workspaceId, current.type, old.data),
      // Restored content must not end up under a lower marking than it had.
      marking: tx.vocabulary.combineMarkings([current.marking, old.marking]),
    };
    return saveRevision(tx, actor, current, next, 'object.restored', `Restored revision ${input.revision}`);
  });
}
