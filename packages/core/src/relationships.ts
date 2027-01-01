import { type RelationshipKind, RELATIONSHIP_KINDS, allowsEndpoints, relationshipKind } from '@military/domain';
import { type Actor, requireRole, visible } from './access.ts';
import { audit } from './audit.ts';
import type { Db, Queryable } from './db.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { type PlanObject, OBJECT_COLUMNS, getObject, toObject } from './objects.ts';

interface Edge {
  id: string;
  kind: string;
  from: string;
  to: string;
}

/** Live relationships touching any of `ids`, limited to those whose two ends the actor may see. */
async function edgesTouching(db: Queryable, actor: Actor, ids: string[]): Promise<Edge[]> {
  const params: unknown[] = [ids];
  const { rows } = await db.query<Edge>(
    `select r.id, r.kind, r.from_id as "from", r.to_id as "to"
     from relationships r join objects f on f.id = r.from_id join objects t on t.id = r.to_id
     where r.removed_at is null and (r.from_id = any($1::uuid[]) or r.to_id = any($1::uuid[]))
       and ${visible(actor, 'f', params)} and ${visible(actor, 't', params)}
     order by r.created_at, r.id`,
    params,
  );
  return rows;
}

async function objectsById(db: Queryable, actor: Actor, ids: string[]): Promise<Map<string, PlanObject>> {
  const params: unknown[] = [ids];
  const { rows } = await db.query<Parameters<typeof toObject>[0]>(
    `select ${OBJECT_COLUMNS} from objects o where o.id = any($1::uuid[]) and ${visible(actor, 'o', params)}`,
    params,
  );
  return new Map(rows.map((r) => [r.id, toObject(r)]));
}

export async function listRelationships(db: Db, actor: Actor, objectId: string) {
  await getObject(db, actor, objectId);
  const edges = await edgesTouching(db, actor, [objectId]);
  const others = await objectsById(db, actor, edges.map((e) => (e.from === objectId ? e.to : e.from)));
  return edges.flatMap((e) => {
    const outgoing = e.from === objectId;
    const other = others.get(outgoing ? e.to : e.from);
    return other ? [{ id: e.id, kind: e.kind, direction: outgoing ? ('out' as const) : ('in' as const), object: other }] : [];
  });
}

async function wouldCycle(db: Queryable, actor: Actor, kind: RelationshipKind, from: string, to: string) {
  // Only relationships the actor can see are followed: refusing because of a hidden one would disclose it.
  const seen = new Set([to]);
  let frontier = [to];
  while (frontier.length > 0) {
    const edges = await edgesTouching(db, actor, frontier);
    const next = new Set<string>();
    for (const e of edges) {
      if (e.kind === kind.key && frontier.includes(e.from) && !seen.has(e.to)) next.add(e.to);
    }
    if (next.has(from)) return true;
    for (const id of next) seen.add(id);
    frontier = [...next];
  }
  return false;
}

export async function createRelationship(
  db: Db,
  actor: Actor,
  input: { kind: string; from: string; to: string },
): Promise<Edge> {
  const kind = relationshipKind(input.kind);
  if (!kind) throw invalid(`Unknown relationship kind "${input.kind}"`);
  if (kind.automatic) throw invalid(`"${kind.label}" is changed in ${kind.changedIn ?? 'the application'}`);
  if (input.from === input.to) throw invalid('An object cannot be related to itself');
  return db.tx(async (tx) => {
    // Without this lock, two concurrent requests could each add half of a cycle.
    await tx.query('select pg_advisory_xact_lock(3)');
    const from = await getObject(tx, actor, input.from);
    const to = await getObject(tx, actor, input.to);
    await requireRole(tx, actor, from.workspaceId, 'editor');
    if (!allowsEndpoints(kind, from.type, to.type)) throw invalid(`"${from.type} ${kind.label} ${to.type}" is not allowed`);
    if (kind.acyclic && (await wouldCycle(tx, actor, kind, from.id, to.id))) {
      throw conflict(`This would make a circular chain of "${kind.label}" relationships`);
    }
    const { rows } = await tx.query<Edge>(
      `insert into relationships (kind, from_id, to_id, created_by) values ($1, $2, $3, $4)
       on conflict do nothing returning id, kind, from_id as "from", to_id as "to"`,
      [kind.key, from.id, to.id, actor.id],
    );
    if (!rows[0]) throw conflict('This relationship already exists');
    await audit(tx, {
      actorId: actor.id,
      action: 'relationship.created',
      workspaceId: from.workspaceId,
      resourceType: 'relationship',
      resourceId: rows[0].id,
      detail: { kind: kind.key, from: from.id, to: to.id },
    });
    return rows[0];
  });
}

/** Returns the IDs of the two objects that were related. */
export async function removeRelationship(db: Db, actor: Actor, id: string): Promise<string[]> {
  return db.tx(async (tx) => {
    const { rows } = await tx.query<{ kind: string; from_id: string; to_id: string }>(
      'select kind, from_id, to_id from relationships where id = $1 and removed_at is null for update',
      [id],
    );
    if (!rows[0]) throw notFound('Relationship');
    const ends = await objectsById(tx, actor, [rows[0].from_id, rows[0].to_id]);
    const from = ends.get(rows[0].from_id);
    if (!from || ends.size < 2) throw notFound('Relationship');
    await requireRole(tx, actor, from.workspaceId, 'editor');
    const kind = relationshipKind(rows[0].kind);
    if (kind?.automatic) throw invalid(`Change this in ${kind.changedIn ?? 'the application'} instead`);
    await tx.query('update relationships set removed_at = now(), removed_by = $2 where id = $1', [id, actor.id]);
    await audit(tx, {
      actorId: actor.id,
      action: 'relationship.removed',
      workspaceId: from.workspaceId,
      resourceType: 'relationship',
      resourceId: id,
    });
    return [rows[0].from_id, rows[0].to_id];
  });
}

/** Finds everything that may need review if the object changes, nearest first. */
export async function analyzeImpact(db: Db, actor: Actor, objectId: string) {
  await getObject(db, actor, objectId);
  const kinds = new Map(RELATIONSHIP_KINDS.map((k) => [k.key, k]));
  const found = new Map<string, { depth: number; via: { kind: string; objectId: string } }>();
  let frontier = new Set([objectId]);
  for (let depth = 1; frontier.size > 0; depth += 1) {
    const next = new Set<string>();
    for (const edge of await edgesTouching(db, actor, [...frontier])) {
      // A kind removed by a fork may still have stored relationships; they carry no impact.
      const affects = kinds.get(edge.kind)?.affects;
      if (!affects) continue;
      const [source, target] = affects === 'to' ? [edge.from, edge.to] : [edge.to, edge.from];
      if (!frontier.has(source) || target === objectId || found.has(target)) continue;
      found.set(target, { depth, via: { kind: edge.kind, objectId: source } });
      next.add(target);
    }
    frontier = next;
  }
  const objects = await objectsById(db, actor, [...found.keys()]);
  return {
    affected: [...found].flatMap(([id, hit]) => {
      const object = objects.get(id);
      return object ? [{ ...hit, object }] : [];
    }),
    // Always present, so it reveals nothing about whether anything was left out.
    notice: 'Covers only the information you can access.',
  };
}
