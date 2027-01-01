/** Review and approval of the items in a plan. See docs/review-and-approval.md. */
import { type ArtifactKind, isArtifact, plainText } from '@military/content';
import {
  type Level,
  type Marking,
  type Opinion,
  type PlanRole,
  type ReviewState,
} from '@military/domain';
import * as Y from 'yjs';
import { type Actor, type Role, requireRole, visible } from './access.ts';
import { loadVersion, toDoc, versionText } from './artifacts.ts';
import { audit } from './audit.ts';
import type { Db, Queryable } from './db.ts';
import { conflict, forbidden, invalid, notFound } from './errors.ts';
import type { Live } from './live.ts';
import { type DiffLine, lineDiff } from './diff.ts';
import { OBJECT_COLUMNS, type PlanObject, getObject, listRevisions, toObject } from './objects.ts';
import { outputs, planState } from './plans.ts';

async function rolesOf(db: Queryable, planId: string, userId: string): Promise<Set<PlanRole>> {
  const { rows } = await db.query<{ role: PlanRole }>('select role from plan_roles where plan_id = $1 and user_id = $2', [planId, userId]);
  return new Set(rows.map((r) => r.role));
}

async function workspaceRole(db: Queryable, actor: Actor, workspaceId: string): Promise<Role> {
  return requireRole(db, actor, workspaceId, 'viewer');
}

export async function listPeople(db: Db, actor: Actor, planId: string) {
  await planState(db, actor, planId);
  const { rows } = await db.query<{ userId: string; subject: string; displayName: string; role: PlanRole }>(
    `select u.id as "userId", u.subject, u.display_name as "displayName", r.role
     from plan_roles r join users u on u.id = r.user_id where r.plan_id = $1
     order by array_position(array['owner', 'approver', 'reviewer'], r.role), u.display_name`,
    [planId],
  );
  return rows;
}

/** Names someone in a plan, or removes them when `assigned` is false. Naming an approver replaces the previous one. */
export async function setPerson(
  db: Db,
  actor: Actor,
  planId: string,
  input: { subject: string; role: PlanRole; assigned: boolean },
): Promise<void> {
  await db.tx(async (tx) => {
    const state = await planState(tx, actor, planId, true);
    const role = await workspaceRole(tx, actor, state.plan.workspaceId);
    const mine = await rolesOf(tx, planId, actor.id);
    if (!mine.has('owner') && role !== 'admin') throw forbidden("Only the plan's owners or a workspace admin name people in a plan");
    const { rows } = await tx.query<{ id: string }>(
      `select u.id from users u join memberships m on m.user_id = u.id and m.workspace_id = $2 where u.subject = $1`,
      [input.subject, state.plan.workspaceId],
    );
    const userId = rows[0]?.id;
    if (!userId) throw invalid('Only members of the workspace can be named in a plan');
    if (input.assigned) {
      if (input.role === 'approver') await tx.query(`delete from plan_roles where plan_id = $1 and role = 'approver'`, [planId]);
      await tx.query(
        `insert into plan_roles (plan_id, user_id, role, created_by) values ($1, $2, $3, $4) on conflict do nothing`,
        [planId, userId, input.role, actor.id],
      );
    } else {
      await tx.query('delete from plan_roles where plan_id = $1 and user_id = $2 and role = $3', [planId, userId, input.role]);
      const owners = await tx.query(`select 1 from plan_roles where plan_id = $1 and role = 'owner'`, [planId]);
      if (owners.rows.length === 0) throw invalid('A plan needs at least one owner');
    }
    await audit(tx, {
      actorId: actor.id,
      action: 'plan.role_set',
      workspaceId: state.plan.workspaceId,
      resourceType: 'plan',
      resourceId: planId,
      detail: { user: userId, role: input.role, assigned: input.assigned },
    });
  });
}

interface ReviewRow {
  id: string;
  plan_id: string;
  object_id: string;
  object_type: string;
  object_revision: number;
  object_content_changed_at: Date | null;
  state: ReviewState;
  revision: number;
  content_version: number | null;
  level: Level;
  caveats: string[];
  note: string | null;
  submitted_by: string;
  submitter: string;
  submitted_at: Date;
  approver_id: string;
  approver: string;
  decided_by: string | null;
  decider: string | null;
  decided_at: Date | null;
  reason: string | null;
  workspace_id: string;
}

/** Reviews the actor may see: of items they can see, under a marking they can read. */
async function reviewRows(db: Queryable, actor: Actor, where: string, params: unknown[]): Promise<ReviewRow[]> {
  const n = params.length;
  const { rows } = await db.query<ReviewRow>(
    `select r.*, o.type_key as object_type, o.revision as object_revision, o.content_changed_at as object_content_changed_at, o.workspace_id,
       s.display_name as submitter, a.display_name as approver, d.display_name as decider
     from reviews r
     join objects o on o.id = r.object_id and o.deleted_at is null
       and o.level = any($${n + 1}::text[]) and o.caveats <@ $${n + 2}::text[]
       and exists (select 1 from memberships vm where vm.workspace_id = o.workspace_id and vm.user_id = $${n + 3}::uuid)
     join users s on s.id = r.submitted_by
     join users a on a.id = r.approver_id
     left join users d on d.id = r.decided_by
     where ${where} and r.level = any($${n + 1}::text[]) and r.caveats <@ $${n + 2}::text[]
     order by r.submitted_at desc, r.id`,
    [...params, db.vocabulary.levelsUpTo(actor.level), actor.caveats, actor.id],
  );
  return rows;
}

/**
 * Whether live content differs from a saved version. Content untouched since `since` is not loaded. With an actor, a
 * version marked above their access counts as changed, since its marking was lowered after.
 */
async function contentDiffers(
  db: Queryable,
  live: Live,
  item: { id: string; type: string; contentChangedAt: Date | null },
  version: number | null,
  since: Date,
  actor?: Actor,
): Promise<boolean> {
  if (version === null || !isArtifact(item.type)) return false;
  if (!item.contentChangedAt || item.contentChangedAt <= since) return false;
  const then = await versionDoc(db, item.id, version, actor);
  if (!then) return true;
  return live.withRoom(item.id, item.type, (now) => !Y.equalSnapshots(Y.snapshot(now), Y.snapshot(then)));
}

async function versionDoc(db: Queryable, id: string, version: number, actor?: Actor): Promise<Y.Doc | undefined> {
  if (actor) return loadVersion(db, actor, id, version).then((v) => v.doc, () => undefined);
  const { rows } = await db.query<{ data: Uint8Array }>('select data from artifact_versions where object_id = $1 and version = $2', [id, version]);
  return rows[0] && toDoc([new Uint8Array(rows[0].data)]);
}

const contentChanged = (db: Queryable, live: Live, actor: Actor, row: ReviewRow) =>
  contentDiffers(db, live, { id: row.object_id, type: row.object_type, contentChangedAt: row.object_content_changed_at }, row.content_version, row.submitted_at, actor);

/** Saves a version of live content for a snapshot, or reuses the latest when nothing has changed since it. */
async function snapshotVersion(db: Queryable, live: Live, actor: Actor, id: string, kind: ArtifactKind, note: string): Promise<number> {
  const { rows } = await db.query<{ version: number; data: Uint8Array }>(
    'select version, data from artifact_versions where object_id = $1 order by version desc limit 1',
    [id],
  );
  const latest = rows[0];
  if (latest) {
    const then = toDoc([new Uint8Array(latest.data)]);
    if (await live.withRoom(id, kind, (now) => Y.equalSnapshots(Y.snapshot(now), Y.snapshot(then)))) return latest.version;
  }
  return live.saveVersion(actor, id, kind, note);
}

/**
 * Follows the relationships that carry impact: "down" finds what may need review if `start` changes, as the impact
 * analysis does; "up" finds what `start` depends on. With an actor, only relationships whose two ends they may see are
 * followed. Without one it is a system check, which also follows deleted items, since deleting something is a change.
 */
async function traverse(db: Queryable, start: string, direction: 'down' | 'up', actor?: Actor) {
  const found = new Map<string, { kind: string; via: string }>();
  let frontier = new Set([start]);
  while (frontier.size > 0) {
    const params: unknown[] = [[...frontier]];
    const ends = actor ? `and ${visible(db, actor, 'f', params)} and ${visible(db, actor, 't', params)}` : '';
    const { rows } = await db.query<{ kind: string; from_id: string; to_id: string }>(
      `select r.kind, r.from_id, r.to_id from relationships r join objects f on f.id = r.from_id join objects t on t.id = r.to_id
       where r.removed_at is null and (r.from_id = any($1::uuid[]) or r.to_id = any($1::uuid[])) ${ends}
       order by r.created_at, r.id`,
      params,
    );
    const next = new Set<string>();
    for (const edge of rows) {
      const affects = db.vocabulary.relationship(edge.kind)?.affects;
      if (!affects) continue;
      const [source, target] = affects === 'to' ? [edge.from_id, edge.to_id] : [edge.to_id, edge.from_id];
      const [from, to] = direction === 'down' ? [source, target] : [target, source];
      if (!frontier.has(from) || to === start || found.has(to)) continue;
      found.set(to, { kind: edge.kind, via: from });
      next.add(to);
    }
    frontier = next;
  }
  return found;
}

/** Like `visible`, but keeps deleted items, so a baseline can show that one was removed. */
function readable(db: Queryable, actor: Actor, alias: string, params: unknown[]): string {
  const start = params.length;
  params.push(db.vocabulary.levelsUpTo(actor.level), actor.caveats, actor.id);
  return `(${alias}.level = any($${start + 1}::text[]) and ${alias}.caveats <@ $${start + 2}::text[]
    and exists (select 1 from memberships vm where vm.workspace_id = ${alias}.workspace_id and vm.user_id = $${start + 3}::uuid))`;
}

type ObjectRow = Parameters<typeof toObject>[0];
export type BaselineState = 'unchanged' | 'changed' | 'removed' | 'added' | 'not_in_baseline';

/**
 * The plan's items against the baseline recorded when it was submitted, limited to what the reader may see. Items
 * already in the plan then but left out (because the approver could not see them) are "not in the approved baseline".
 */
async function baselineOf(db: Queryable, live: Live, actor: Actor, row: ReviewRow) {
  const params: unknown[] = [row.id, row.plan_id];
  const { rows: base } = await db.query<ObjectRow & {
    slot: string | null; base_revision: number; content_version: number | null; deleted_at: Date | null; content_changed_at: Date | null; still_in: boolean;
  }>(
    `select nullif(b.slot, '') as slot, b.revision as base_revision, b.content_version, ${OBJECT_COLUMNS}, o.deleted_at, o.content_changed_at,
       exists (select 1 from relationships x where x.kind = 'in_plan' and x.from_id = b.object_id and x.to_id = $2
               and coalesce(x.slot, '') = b.slot and x.removed_at is null) as still_in
     from baseline_items b join objects o on o.id = b.object_id
     where b.review_id = $1 and ${readable(db, actor, 'o', params)}
     order by o.title, o.id`,
    params,
  );
  const items: { slot: string | null; state: BaselineState; object: PlanObject }[] = [];
  for (const b of base) {
    const object = toObject(b);
    let state: BaselineState = 'unchanged';
    if (b.deleted_at || !b.still_in) state = 'removed';
    else if (
      b.revision !== b.base_revision ||
      (await contentDiffers(db, live, { id: b.id, type: b.type_key, contentChangedAt: b.content_changed_at }, b.content_version, row.submitted_at, actor))
    ) state = 'changed';
    items.push({ slot: b.slot, state, object });
  }
  const nowParams: unknown[] = [row.id, row.plan_id, row.submitted_at];
  const { rows: now } = await db.query<ObjectRow & { slot: string | null; after: boolean }>(
    `select x.slot, x.created_at > $3 as after, ${OBJECT_COLUMNS}
     from relationships x join objects o on o.id = x.from_id
     where x.kind = 'in_plan' and x.to_id = $2 and x.removed_at is null and ${visible(db, actor, 'o', nowParams)}
       and not exists (select 1 from baseline_items b where b.review_id = $1 and b.object_id = x.from_id and b.slot = coalesce(x.slot, ''))
     order by x.created_at, x.id`,
    nowParams,
  );
  for (const n of now) items.push({ slot: n.slot, state: n.after ? 'added' : 'not_in_baseline', object: toObject(n) });
  return items;
}

/** What the item depends on that has changed since it was submitted, as far as the reader can see. */
async function dependencyChanges(db: Queryable, actor: Actor, row: ReviewRow) {
  const up = await traverse(db, row.object_id, 'up', actor);
  // For the plan, its own items are compared in the baseline instead.
  const ids = [...up].filter(([, hit]) => !(row.object_id === row.plan_id && hit.kind === 'in_plan' && hit.via === row.plan_id)).map(([id]) => id);
  if (ids.length === 0) return [];
  const params: unknown[] = [ids, row.submitted_at];
  const { rows } = await db.query<ObjectRow & { changed_at: Date }>(
    `select ${OBJECT_COLUMNS}, greatest(o.updated_at, o.content_changed_at) as changed_at from objects o
     where o.id = any($1::uuid[]) and (o.updated_at > $2 or o.content_changed_at > $2) and ${visible(db, actor, 'o', params)}
     order by changed_at desc`,
    params,
  );
  return rows.map((r) => ({ object: toObject(r), changedAt: r.changed_at, via: up.get(r.id)! }));
}

/** How much has changed since an item was submitted: the item itself, what it depends on, and for the plan, its baseline. */
async function summarize(db: Queryable, live: Live, actor: Actor, row: ReviewRow) {
  const item = row.object_revision !== row.revision || (await contentChanged(db, live, actor, row));
  const dependencies = (await dependencyChanges(db, actor, row)).length;
  const baseline = row.object_id === row.plan_id
    ? (await baselineOf(db, live, actor, row)).filter((b) => b.state !== 'unchanged' && b.state !== 'not_in_baseline').length
    : 0;
  return { item, dependencies, baseline };
}

/** The changes in detail: fields and content compared with the snapshot, changed dependencies, and the baseline. */
export async function reviewChanges(db: Db, actor: Actor, live: Live, reviewId: string) {
  const row = await getReview(db, actor, reviewId);
  const now = await getObject(db, actor, row.object_id);
  let fields: { field: string; before: unknown; after: unknown }[] | null = [];
  if (row.object_revision !== row.revision) {
    const [then] = await listRevisions(db, actor, row.object_id, row.revision);
    // A revision marked above the reader's access cannot be compared.
    if (!then) fields = null;
    else {
      if (then.title !== now.title) fields.push({ field: 'title', before: then.title, after: now.title });
      if (then.marking.level !== now.marking.level || then.marking.caveats.join() !== now.marking.caveats.join()) {
        fields.push({ field: 'marking', before: then.marking, after: now.marking });
      }
      for (const key of new Set([...Object.keys(then.data), ...Object.keys(now.data)])) {
        const [a, b] = [then.data[key] ?? null, now.data[key] ?? null];
        if (JSON.stringify(a) !== JSON.stringify(b)) fields.push({ field: key, before: a, after: b });
      }
    }
  }
  let content: DiffLine[] | null = null;
  const contentMoved = await contentChanged(db, live, actor, row);
  if (contentMoved) {
    const kind = row.object_type as ArtifactKind;
    const before = await versionText(db, actor, row.object_id, row.content_version!).then((v) => v.text, () => null);
    const after = await live.withRoom(row.object_id, kind, (doc) => plainText(kind, doc));
    content = before === null ? null : lineDiff(before, after);
  }
  return {
    reviewId: row.id,
    type: now.type,
    since: row.submitted_at,
    item: { changed: row.object_revision !== row.revision || contentMoved, fields, content },
    dependencies: await dependencyChanges(db, actor, row),
    baseline: row.object_id === row.plan_id ? await baselineOf(db, live, actor, row) : null,
    // Always present, so it reveals nothing about whether anything was left out.
    notice: 'Covers only the information you can access.',
  };
}

async function toReview(db: Queryable, live: Live, actor: Actor, row: ReviewRow) {
  const { rows: opinions } = await db.query<{ userId: string; name: string; opinion: Opinion; comment: string | null; at: Date }>(
    `select o.user_id as "userId", u.display_name as name, o.opinion, o.comment, o.created_at as at
     from review_opinions o join users u on u.id = o.user_id where o.review_id = $1 order by o.created_at`,
    [row.id],
  );
  const open = row.state === 'in_review' || row.state === 'approved';
  const changes = open ? await summarize(db, live, actor, row) : { item: false, dependencies: 0, baseline: 0 };
  const changed = changes.item || changes.dependencies > 0 || changes.baseline > 0;
  return {
    id: row.id,
    planId: row.plan_id,
    objectId: row.object_id,
    state: row.state,
    revision: row.revision,
    contentVersion: row.content_version,
    marking: { level: row.level, caveats: row.caveats } satisfies Marking,
    note: row.note,
    submittedBy: { id: row.submitted_by, name: row.submitter },
    submittedAt: row.submitted_at,
    approver: { id: row.approver_id, name: row.approver },
    decidedBy: row.decided_by ? { id: row.decided_by, name: row.decider! } : null,
    decidedAt: row.decided_at,
    reason: row.reason,
    opinions,
    /** For a review in progress, changed since it was submitted; for an approval, changed since approval. */
    changed,
    /** What changed: the item itself, how many items it depends on, and for the plan, how many baseline items. */
    changes,
  };
}
export type Review = Awaited<ReturnType<typeof toReview>>;

/** Reviews of the plan's items, newest first, optionally for one item. */
export async function listReviews(db: Db, actor: Actor, live: Live, planId: string, objectId?: string): Promise<Review[]> {
  await planState(db, actor, planId);
  const params: unknown[] = [planId];
  let where = 'r.plan_id = $1';
  if (objectId) where += ` and r.object_id = $${params.push(objectId)}`;
  const rows = await reviewRows(db, actor, where, params);
  return Promise.all(rows.map((r) => toReview(db, live, actor, r)));
}

async function getReview(db: Queryable, actor: Actor, id: string, lock = false): Promise<ReviewRow> {
  if (lock) await db.query('select 1 from reviews where id = $1 for update', [id]);
  const [row] = await reviewRows(db, actor, 'r.id = $1', [id]);
  if (!row) throw notFound('Review');
  return row;
}

/** Submits an item in the plan, or the plan itself, to the plan's approver. */
export async function submit(db: Db, actor: Actor, live: Live, planId: string, input: { objectId: string; note?: string | undefined }) {
  const state = await planState(db, actor, planId);
  await requireRole(db, actor, state.plan.workspaceId, 'editor');
  if (!(await rolesOf(db, planId, actor.id)).has('owner')) throw forbidden("Only the plan's owners submit items for approval");
  const item = input.objectId === planId ? state.plan : await getObject(db, actor, input.objectId);
  if (item.id !== planId && !(await outputs(db, actor, planId)).some((o) => o.object.id === item.id)) {
    throw invalid('Only the plan and the items in it can be submitted with it');
  }
  const { rows: approvers } = await db.query<{ id: string; level: Level; caveats: string[]; member: boolean }>(
    `select u.id, u.level, u.caveats, exists (select 1 from memberships m where m.user_id = u.id and m.workspace_id = $2) as member
     from plan_roles r join users u on u.id = r.user_id where r.plan_id = $1 and r.role = 'approver'`,
    [planId, state.plan.workspaceId],
  );
  const approver = approvers[0];
  if (!approver) throw invalid("Name the plan's approver first");
  if (!approver.member || !db.vocabulary.canAccess(approver, item.marking)) throw invalid('The approver is not cleared to see this item');
  const open = await reviewRows(db, actor, `r.plan_id = $1 and r.object_id = $2 and r.state = 'in_review'`, [planId, item.id]);
  if (open.length > 0) throw conflict('This is already in review');

  // The exact content being approved is kept as a version.
  const contentVersion = isArtifact(item.type) ? await live.saveVersion(actor, item.id, item.type as ArtifactKind, 'Submitted for approval') : null;
  // Submitting the plan also records its items: those both the submitter and the approver can see. An item that
  // fills no slot is recorded with an empty one.
  const baseline: { slot: string; id: string; revision: number; version: number | null }[] = [];
  if (item.id === planId) {
    for (const o of await outputs(db, actor, planId)) {
      if (!db.vocabulary.canAccess(approver, o.object.marking)) continue;
      const version = isArtifact(o.object.type)
        ? await snapshotVersion(db, live, actor, o.object.id, o.object.type, 'Submitted with the plan for approval')
        : null;
      baseline.push({ slot: o.slot ?? '', id: o.object.id, revision: o.object.revision, version });
    }
  }
  let told: string[] = [];
  const id = await db.tx(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `insert into reviews (plan_id, object_id, state, revision, content_version, level, caveats, note, submitted_by, approver_id)
       values ($1, $2, 'in_review', $3, $4, $5, $6, $7, $8, $9)
       on conflict do nothing returning id`,
      [planId, item.id, item.revision, contentVersion, item.marking.level, item.marking.caveats, input.note ?? null, actor.id, approver.id],
    );
    if (!rows[0]) throw conflict('This is already in review');
    for (const b of baseline) {
      await tx.query(
        `insert into baseline_items (review_id, object_id, slot, revision, content_version) values ($1, $2, $3, $4, $5) on conflict do nothing`,
        [rows[0].id, b.id, b.slot, b.revision, b.version],
      );
    }
    await audit(tx, {
      actorId: actor.id,
      action: 'review.submitted',
      workspaceId: state.plan.workspaceId,
      resourceType: 'review',
      resourceId: rows[0].id,
      detail: { plan: planId, object: item.id, revision: item.revision, contentVersion, approver: approver.id, baselineItems: baseline.length },
    });
    told = await notice(tx, actor, rows[0].id, [approver.id, ...(await reviewers(tx, planId))], 'review_requested', 'submitted');
    return rows[0].id;
  });
  live.notify(told, item.id);
  return toReview(db, live, actor, await getReview(db, actor, id));
}

export async function setOpinion(db: Db, actor: Actor, live: Live, reviewId: string, input: { opinion: Opinion; comment?: string | undefined }) {
  await db.tx(async (tx) => {
    const review = await getReview(tx, actor, reviewId, true);
    if (review.state !== 'in_review') throw conflict('This review is closed');
    if (!(await rolesOf(tx, review.plan_id, actor.id)).has('reviewer')) throw forbidden("Only the plan's reviewers record concurrence");
    await tx.query(
      `insert into review_opinions (review_id, user_id, opinion, comment) values ($1, $2, $3, $4)
       on conflict (review_id, user_id) do update set opinion = excluded.opinion, comment = excluded.comment, created_at = now()`,
      [reviewId, actor.id, input.opinion, input.comment ?? null],
    );
    await audit(tx, {
      actorId: actor.id,
      action: 'review.opinion',
      workspaceId: review.workspace_id,
      resourceType: 'review',
      resourceId: reviewId,
      detail: { opinion: input.opinion },
    });
  });
  return toReview(db, live, actor, await getReview(db, actor, reviewId));
}

/**
 * Tells people about a review. People who lose access meanwhile are skipped when the inbox is read, as with comments.
 * Returns who was told, so open browsers can be updated.
 */
async function notice(tx: Queryable, actor: Actor, reviewId: string, userIds: string[], reason: 'review_requested' | 'decided', event: string) {
  const { rows } = await tx.query<{ user_id: string }>(
    `insert into notifications (user_id, review_id, actor_id, reason, event)
     select distinct u, $1::uuid, $2::uuid, $3, $4 from unnest($5::uuid[]) as u where u <> $2::uuid
     returning user_id`,
    [reviewId, actor.id, reason, event, userIds],
  );
  return rows.map((r) => r.user_id);
}
const owners = async (tx: Queryable, planId: string) =>
  (await tx.query<{ user_id: string }>(`select user_id from plan_roles where plan_id = $1 and role = 'owner'`, [planId])).rows.map((r) => r.user_id);
const reviewers = async (tx: Queryable, planId: string) =>
  (await tx.query<{ user_id: string }>(`select user_id from plan_roles where plan_id = $1 and role = 'reviewer'`, [planId])).rows.map((r) => r.user_id);

/** Records a decision in the item's comment thread, under the item's current marking, so discussion and outcome sit together. */
async function recordDecision(tx: Queryable, actor: Actor, objectId: string, body: string): Promise<void> {
  await tx.query(
    `insert into comments (object_id, kind, body, level, caveats, author_id)
     select id, 'decision', $2, level, caveats, $3 from objects where id = $1`,
    [objectId, body, actor.id],
  );
}

const snapshotText = (r: ReviewRow) => `revision ${r.revision}${r.content_version !== null ? `, content version ${r.content_version}` : ''}`;

export async function decide(
  db: Db,
  actor: Actor,
  live: Live,
  reviewId: string,
  input: { decision: 'approve' | 'send_back'; reason?: string | undefined },
) {
  let told: string[] = [];
  let objectId = '';
  await db.tx(async (tx) => {
    const review = await getReview(tx, actor, reviewId, true);
    if (review.state !== 'in_review') throw conflict('This review is closed');
    if (review.approver_id !== actor.id) throw forbidden('Only the approver it was submitted to can decide');
    if (input.decision === 'send_back' && !input.reason) throw invalid('Sending back needs a reason');
    if (input.decision === 'approve' && review.submitted_by === actor.id) {
      const { rows } = await tx.query<{ allow: boolean }>('select allow_self_approval as allow from workspaces where id = $1', [review.workspace_id]);
      if (!rows[0]?.allow) throw forbidden('You submitted this, so someone else must approve it. A workspace admin can allow self-approval.');
    }
    if (input.decision === 'approve') {
      await tx.query(
        `update reviews set state = 'superseded' where plan_id = $1 and object_id = $2 and state = 'approved'`,
        [review.plan_id, review.object_id],
      );
    }
    const next: ReviewState = input.decision === 'approve' ? 'approved' : 'changes_requested';
    await tx.query('update reviews set state = $2, decided_by = $3, decided_at = now(), reason = $4 where id = $1', [
      reviewId,
      next,
      actor.id,
      input.reason ?? null,
    ]);
    const what = snapshotText(review);
    await recordDecision(
      tx,
      actor,
      review.object_id,
      input.decision === 'approve'
        ? `Approved (${what}).${input.reason ? ` ${input.reason}` : ''}`
        : `Sent back for changes (${what}): ${input.reason}`,
    );
    await audit(tx, {
      actorId: actor.id,
      action: input.decision === 'approve' ? 'review.approved' : 'review.sent_back',
      workspaceId: review.workspace_id,
      resourceType: 'review',
      resourceId: reviewId,
      detail: { plan: review.plan_id, object: review.object_id, revision: review.revision, contentVersion: review.content_version },
    });
    objectId = review.object_id;
    told = await notice(tx, actor, reviewId, [review.submitted_by, ...(await owners(tx, review.plan_id))], 'decided',
      input.decision === 'approve' ? 'approved' : 'sent_back');
  });
  live.notify(told, objectId);
  return toReview(db, live, actor, await getReview(db, actor, reviewId));
}

/** Withdraws a submission (an owner or the submitter), or an approval (its approver, with a reason). */
export async function withdraw(db: Db, actor: Actor, live: Live, reviewId: string, input: { reason?: string | undefined }) {
  let told: string[] = [];
  let objectId = '';
  await db.tx(async (tx) => {
    const review = await getReview(tx, actor, reviewId, true);
    let next: ReviewState;
    if (review.state === 'in_review') {
      const owner = (await rolesOf(tx, review.plan_id, actor.id)).has('owner');
      if (!owner && review.submitted_by !== actor.id) throw forbidden("Only the plan's owners or the submitter withdraw a submission");
      next = 'withdrawn';
    } else if (review.state === 'approved') {
      if (review.approver_id !== actor.id) throw forbidden('Only the approver can withdraw an approval');
      if (!input.reason) throw invalid('Withdrawing an approval needs a reason');
      next = 'revoked';
      await recordDecision(tx, actor, review.object_id, `Approval withdrawn (${snapshotText(review)}): ${input.reason}`);
    } else {
      throw conflict('Only a review in progress or an approval can be withdrawn');
    }
    await tx.query('update reviews set state = $2, decided_by = $3, decided_at = now(), reason = $4 where id = $1', [
      reviewId,
      next,
      actor.id,
      input.reason ?? null,
    ]);
    await audit(tx, {
      actorId: actor.id,
      action: next === 'withdrawn' ? 'review.withdrawn' : 'review.revoked',
      workspaceId: review.workspace_id,
      resourceType: 'review',
      resourceId: reviewId,
      detail: { plan: review.plan_id, object: review.object_id },
    });
    // A withdrawn submission needs nobody's attention; a withdrawn approval does.
    objectId = review.object_id;
    if (next === 'revoked') {
      told = await notice(tx, actor, reviewId, [review.submitted_by, ...(await owners(tx, review.plan_id))], 'decided', 'revoked');
    }
  });
  live.notify(told, objectId);
  return toReview(db, live, actor, await getReview(db, actor, reviewId));
}

/** Reviews in progress that need the actor: as approver, or as a reviewer who has not given an opinion. */
export async function waiting(db: Db, actor: Actor) {
  const params: unknown[] = [actor.id, db.vocabulary.levelsUpTo(actor.level), actor.caveats];
  const { rows } = await db.query<{
    id: string; plan_id: string; plan_title: string; object_id: string; object_title: string; workspace_id: string;
    as_approver: boolean; submitter: string; submitted_at: Date; level: Level; caveats: string[];
    object_level: Level; object_caveats: string[];
  }>(
    `select r.id, r.plan_id, p.title as plan_title, r.object_id, o.title as object_title, o.workspace_id,
       r.approver_id = $1 as as_approver, s.display_name as submitter, r.submitted_at, r.level, r.caveats,
       o.level as object_level, o.caveats as object_caveats
     from reviews r join objects o on o.id = r.object_id join objects p on p.id = r.plan_id join users s on s.id = r.submitted_by
     where r.state = 'in_review' and r.level = any($2::text[]) and r.caveats <@ $3::text[]
       and ${visible(db, actor, 'o', params)} and ${visible(db, actor, 'p', params)}
       and (r.approver_id = $1 or (
         exists (select 1 from plan_roles pr where pr.plan_id = r.plan_id and pr.user_id = $1 and pr.role = 'reviewer')
         and not exists (select 1 from review_opinions ro where ro.review_id = r.id and ro.user_id = $1)))
     order by r.submitted_at`,
    params,
  );
  return rows.map((r) => ({
    reviewId: r.id,
    as: r.as_approver ? ('approver' as const) : ('reviewer' as const),
    submittedBy: r.submitter,
    submittedAt: r.submitted_at,
    marking: { level: r.level, caveats: r.caveats } satisfies Marking,
    plan: { id: r.plan_id, title: r.plan_title },
    object: { id: r.object_id, title: r.object_title, workspaceId: r.workspace_id, marking: { level: r.object_level, caveats: r.object_caveats } satisfies Marking },
  }));
}

/**
 * After items change, tells the owners and approver of each approval that no longer matches. Each hears once per
 * approval, and only about a change they can see: someone who cannot see the first change still hears about a later one.
 */
export async function flagChanges(db: Db, live: Live, ids: string[], by: string | undefined): Promise<void> {
  const { rows: any } = await db.query(`select 1 from reviews where state = 'approved' limit 1`);
  if (any.length === 0) return;
  for (const cause of new Set(ids)) {
    const affected = [cause, ...(await traverse(db, cause, 'down')).keys()];
    const { rows } = await db.query<{
      id: string; plan_id: string; object_id: string; type_key: string; revision: number; object_revision: number;
      content_version: number | null; content_changed_at: Date | null; submitted_at: Date; approver_id: string; workspace_id: string;
      level: Level; caveats: string[]; object_level: Level; object_caveats: string[]; cause_level: Level; cause_caveats: string[]; cause_moved: boolean;
    }>(
      `select r.id, r.plan_id, r.object_id, o.type_key, r.revision, o.revision as object_revision, r.content_version,
         o.content_changed_at, r.submitted_at, r.approver_id, o.workspace_id, r.level, r.caveats,
         o.level as object_level, o.caveats as object_caveats, c.level as cause_level, c.caveats as cause_caveats,
         (c.updated_at > r.submitted_at or c.content_changed_at > r.submitted_at or c.deleted_at > r.submitted_at) as cause_moved
       from reviews r join objects o on o.id = r.object_id and o.deleted_at is null join objects c on c.id = $2
       where r.state = 'approved' and r.object_id = any($1::uuid[])`,
      [affected, cause],
    );
    for (const r of rows) {
      let moved: boolean;
      if (r.object_id !== cause) moved = r.cause_moved;
      else {
        moved = r.revision !== r.object_revision ||
          (await contentDiffers(db, live, { id: r.object_id, type: r.type_key, contentChangedAt: r.content_changed_at }, r.content_version, r.submitted_at));
        // The plan also changes when items join or leave it after it was submitted.
        if (!moved && r.object_id === r.plan_id) {
          const { rows: membership } = await db.query<{ moved: boolean }>(
            `select exists (select 1 from baseline_items b where b.review_id = $1 and not exists (
                 select 1 from relationships x where x.kind = 'in_plan' and x.from_id = b.object_id and x.to_id = $2
                   and coalesce(x.slot, '') = b.slot and x.removed_at is null))
               or exists (select 1 from relationships x where x.kind = 'in_plan' and x.to_id = $2 and x.removed_at is null
                 and x.created_at > $3) as moved`,
            [r.id, r.plan_id, r.submitted_at],
          );
          moved = membership[0]!.moved;
        }
      }
      if (!moved) continue;
      // Open pages showing the approval are told the first time it stops matching.
      const { rows: first } = await db.query('update reviews set flagged_at = now() where id = $1 and flagged_at is null returning id', [r.id]);
      if (first.length > 0) live.changed([r.object_id, r.plan_id], by);
      const people = [r.approver_id, ...(await owners(db, r.plan_id))].filter((u) => u !== by);
      const { rows: users } = await db.query<{ id: string; level: Level; caveats: string[] }>(
        `select u.id, u.level, u.caveats from users u join memberships m on m.user_id = u.id and m.workspace_id = $2
         where u.id = any($1::uuid[])`,
        [people, r.workspace_id],
      );
      const cleared = users.filter((u) =>
        db.vocabulary.canAccess(u, { level: r.level, caveats: r.caveats }) &&
        db.vocabulary.canAccess(u, { level: r.object_level, caveats: r.object_caveats }) &&
        db.vocabulary.canAccess(u, { level: r.cause_level, caveats: r.cause_caveats }));
      if (cleared.length === 0) continue;
      const { rows: told } = await db.query<{ user_id: string }>(
        `insert into notifications (user_id, review_id, actor_id, reason, event, cause_id)
         select u, $1::uuid, $2::uuid, 'changed', 'changed', $3::uuid from unnest($4::uuid[]) as u
         on conflict (review_id, user_id) where reason = 'changed' do nothing
         returning user_id`,
        [r.id, by ?? null, cause, cleared.map((u) => u.id)],
      );
      live.notify(told.map((t) => t.user_id), r.object_id);
    }
  }
}
