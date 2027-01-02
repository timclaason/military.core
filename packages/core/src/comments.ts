import { type Level, type Marking } from '@military/domain';
import { type Actor, canSee, requireItemRole, visible } from './access.ts';
import { audit } from './audit.ts';
import type { Db } from './db.ts';
import { invalid, notFound } from './errors.ts';
import { getObject } from './objects.ts';

interface CommentRow {
  id: string;
  thread_id: string | null;
  kind: 'comment' | 'decision';
  body: string;
  quote: string | null;
  anchor: string | null;
  level: Level;
  caveats: string[];
  author: string;
  created_at: Date;
  resolved_at: Date | null;
  resolved_by_name: string | null;
}

export async function listComments(db: Db, actor: Actor, objectId: string) {
  await getObject(db, actor, objectId);
  const { rows } = await db.query<CommentRow>(
    `select c.*, u.display_name as author, r.display_name as resolved_by_name
     from comments c join users u on u.id = c.author_id left join users r on r.id = c.resolved_by
     where c.object_id = $1 and c.level = any($2::text[]) and c.caveats <@ $3::text[]
     order by c.created_at, c.id`,
    [objectId, db.vocabulary.levelsUpTo(actor.level), actor.caveats],
  );
  return rows.map((r) => ({
    id: r.id,
    threadId: r.thread_id,
    kind: r.kind,
    body: r.body,
    quote: r.quote,
    anchor: r.anchor,
    marking: { level: r.level, caveats: r.caveats } satisfies Marking,
    author: r.author,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_by_name,
  }));
}

export interface NewComment {
  body: string;
  kind: 'comment' | 'decision';
  threadId?: string | undefined;
  quote?: string | undefined;
  anchor?: string | undefined;
  /** User IDs of people who can see the item, to notify. */
  mentions: string[];
}

export async function addComment(db: Db, actor: Actor, objectId: string, input: NewComment) {
  return db.tx(async (tx) => {
    const object = await getObject(tx, actor, objectId, true);
    await requireItemRole(tx, actor, object, 'editor');
    if (input.threadId) {
      const { rows } = await tx.query(
        `select 1 from comments where id = $1 and object_id = $2 and thread_id is null
         and level = any($3::text[]) and caveats <@ $4::text[]`,
        [input.threadId, objectId, db.vocabulary.levelsUpTo(actor.level), actor.caveats],
      );
      if (rows.length === 0) throw notFound('Thread');
    }
    const { rows } = await tx.query<{ id: string }>(
      `insert into comments (object_id, thread_id, kind, body, quote, anchor, level, caveats, author_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [
        objectId, input.threadId ?? null, input.kind, input.body, input.quote ?? null, input.anchor ?? null,
        object.marking.level, object.marking.caveats, actor.id,
      ],
    );
    const id = rows[0]!.id;
    // People who lack access are skipped at delivery (see listInbox), and the author is not told who they are.
    const { rows: notified } = await tx.query<{ user_id: string }>(
      `insert into notifications (user_id, comment_id, reason)
       select m.user_id, $1::uuid, case when m.user_id = any($2::uuid[]) then 'mention' else 'reply' end
       from (select u.id as user_id from users u join objects o on o.id = $3 where ${canSee('o', 'u.id')}) m
       where m.user_id <> $4 and (m.user_id = any($2::uuid[]) or m.user_id in (
         select c.author_id from comments c where c.id = $5::uuid or c.thread_id = $5::uuid))
       returning user_id`,
      [id, input.mentions, object.id, actor.id, input.threadId ?? null],
    );
    await audit(tx, {
      actorId: actor.id,
      action: input.kind === 'decision' ? 'decision.recorded' : 'comment.added',
      workspaceId: object.workspaceId,
      resourceType: 'comment',
      resourceId: id,
      detail: { object: objectId },
    });
    return { id, notified: notified.map((n) => n.user_id) };
  });
}

/** Resolves or reopens a thread. Returns the ID of the object it belongs to. */
export async function setResolved(db: Db, actor: Actor, commentId: string, resolved: boolean): Promise<string> {
  return db.tx(async (tx) => {
    const { rows } = await tx.query<{ object_id: string; thread_id: string | null }>(
      'select object_id, thread_id from comments where id = $1 and level = any($2::text[]) and caveats <@ $3::text[] for update',
      [commentId, db.vocabulary.levelsUpTo(actor.level), actor.caveats],
    );
    if (!rows[0]) throw notFound('Comment');
    const object = await getObject(tx, actor, rows[0].object_id).catch(() => {
      throw notFound('Comment');
    });
    await requireItemRole(tx, actor, object, 'editor');
    if (rows[0].thread_id) throw invalid('Resolve the comment that started the thread');
    await tx.query(
      `update comments set resolved_at = case when $2::boolean then now() end,
         resolved_by = case when $2::boolean then $3::uuid end where id = $1`,
      [commentId, resolved, actor.id],
    );
    await audit(tx, {
      actorId: actor.id,
      action: resolved ? 'comment.resolved' : 'comment.reopened',
      workspaceId: object.workspaceId,
      resourceType: 'comment',
      resourceId: commentId,
    });
    return object.id;
  });
}

export async function listInbox(db: Db, actor: Actor) {
  const params: unknown[] = [actor.id, db.vocabulary.levelsUpTo(actor.level), actor.caveats];
  const object = (r: { object_id: string; workspace_id: string; title: string; object_level: Level; object_caveats: string[] }) => ({
    id: r.object_id,
    workspaceId: r.workspace_id,
    title: r.title,
    marking: { level: r.object_level, caveats: r.object_caveats } satisfies Marking,
  });
  const { rows: about } = await db.query<{
    id: string; reason: 'mention' | 'reply'; created_at: Date; read_at: Date | null; body: string;
    level: Level; caveats: string[]; author: string; object_id: string; workspace_id: string; title: string;
    object_level: Level; object_caveats: string[];
  }>(
    `select n.id, n.reason, n.created_at, n.read_at, c.body, c.level, c.caveats, u.display_name as author,
       o.id as object_id, o.workspace_id, o.title, o.level as object_level, o.caveats as object_caveats
     from notifications n join comments c on c.id = n.comment_id join users u on u.id = c.author_id
     join objects o on o.id = c.object_id
     where n.user_id = $1 and c.level = any($2::text[]) and c.caveats <@ $3::text[] and ${visible(db, actor, 'o', params)}
     order by n.created_at desc limit 100`,
    params,
  );
  const reviewParams: unknown[] = [actor.id, db.vocabulary.levelsUpTo(actor.level), actor.caveats];
  // Reviews carry the item's marking when submitted, so a notice is shown only if both it and the item are readable.
  const { rows: reviews } = await db.query<{
    id: string; reason: 'review_requested' | 'decided' | 'changed'; event: string; created_at: Date; read_at: Date | null;
    note: string | null; decision_reason: string | null; level: Level; caveats: string[]; author: string | null; cause: string | null;
    object_id: string; workspace_id: string; title: string; object_level: Level; object_caveats: string[]; plan_id: string;
  }>(
    `select n.id, n.reason, n.event, n.created_at, n.read_at, r.note, r.reason as decision_reason, r.level, r.caveats,
       u.display_name as author, o.id as object_id, o.workspace_id, o.title, o.level as object_level, o.caveats as object_caveats,
       r.plan_id, case when n.cause_id <> r.object_id then c.title end as cause
     from notifications n join reviews r on r.id = n.review_id left join users u on u.id = n.actor_id
     join objects o on o.id = r.object_id left join objects c on c.id = n.cause_id
     where n.user_id = $1 and r.level = any($2::text[]) and r.caveats <@ $3::text[] and ${visible(db, actor, 'o', reviewParams)}
       -- A change notice is shown only while the reader can still see what changed.
       and (n.cause_id is null or ${visible(db, actor, 'c', reviewParams)})
     order by n.created_at desc limit 100`,
    reviewParams,
  );
  return [
    ...about.map((r) => ({
      id: r.id,
      reason: r.reason,
      event: null as string | null,
      planId: null as string | null,
      createdAt: r.created_at,
      read: r.read_at !== null,
      author: r.author,
      body: r.body,
      marking: { level: r.level, caveats: r.caveats } satisfies Marking,
      object: object(r),
    })),
    ...reviews.map((r) => ({
      id: r.id,
      reason: r.reason,
      event: r.event,
      planId: r.plan_id,
      createdAt: r.created_at,
      read: r.read_at !== null,
      author: r.author,
      body: (r.event === 'submitted' ? r.note : r.event === 'changed' ? (r.cause && `${r.cause} changed`) : r.decision_reason) ?? '',
      marking: { level: r.level, caveats: r.caveats } satisfies Marking,
      object: object(r),
    })),
  ]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 100);
}

export async function markRead(db: Db, actor: Actor, ids: string[]): Promise<void> {
  await db.query('update notifications set read_at = coalesce(read_at, now()) where user_id = $1 and id = any($2::uuid[])', [
    actor.id, ids,
  ]);
}
