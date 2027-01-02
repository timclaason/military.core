import { type ArtifactKind, coaParts, initialContent, isArtifact, plainText, referencedIds, replaceContent, scopeDocument } from '@military/content';
import { type Level, type Marking, BLANK_TEMPLATE } from '@military/domain';
import * as Y from 'yjs';
import { type Actor, requireItemRole, visible } from './access.ts';
import { audit } from './audit.ts';
import type { Db, Queryable } from './db.ts';
import { invalid, notFound } from './errors.ts';
import type { Live } from './live.ts';
import { type PlanObject, createObjectIn, getObject, lockForEdit, saveRevision } from './objects.ts';

/** Stays below the size limit of a PostgreSQL search vector. */
const MAX_INDEXED_TEXT = 300_000;

export async function loadContent(db: Queryable, id: string): Promise<Uint8Array[]> {
  const { rows } = await db.query<{ data: Uint8Array }>('select data from artifact_updates where object_id = $1 order by id', [id]);
  return rows.map((r) => new Uint8Array(r.data));
}

export const toDoc = (updates: Uint8Array[]) => {
  const doc = new Y.Doc();
  for (const update of updates) Y.applyUpdate(doc, update);
  return doc;
};

/** Replaces the stored updates with one. Rows added meanwhile, including by another server, are left alone. */
export async function compactContent(db: Db, id: string): Promise<void> {
  await db.tx(async (tx) => {
    const { rows } = await tx.query<{ id: string | number; data: Uint8Array }>(
      'select id, data from artifact_updates where object_id = $1 order by id for update',
      [id],
    );
    if (rows.length < 2) return;
    const merged = Y.encodeStateAsUpdate(toDoc(rows.map((r) => new Uint8Array(r.data))));
    await tx.query('delete from artifact_updates where id = any($1::bigint[])', [rows.map((r) => String(r.id))]);
    await tx.query('insert into artifact_updates (object_id, data) values ($1, $2)', [id, Buffer.from(merged)]);
  });
}

/** Points a new document's tables at its plan, and gives a new course of action the plan's H-hour. */
function fitToPlan(type: ArtifactKind, content: Uint8Array, plan: { id: string; hHour?: string | undefined } | undefined): Uint8Array {
  if (type !== 'document' && !(type === 'course_of_action' && plan?.hHour)) return content;
  const doc = toDoc([content]);
  if (type === 'document') scopeDocument(doc, plan?.id);
  else coaParts(doc).settings.set('hHour', plan!.hHour);
  return Y.encodeStateAsUpdate(doc);
}

export async function createArtifact(
  db: Db,
  actor: Actor,
  live: Live,
  input: { workspaceId: string; type: ArtifactKind; title: string; marking: Marking; template?: string | undefined; copyFrom?: string | undefined },
  /** The plan a new item is being created in, which it then belongs to. */
  plan?: { id: string; hHour?: string | undefined },
): Promise<PlanObject> {
  let content: Uint8Array | undefined;
  const template = input.template ?? BLANK_TEMPLATE;
  const outline = input.type === 'document' ? db.vocabulary.template(template)?.outline : [];
  if (!outline || (input.type !== 'document' && template !== BLANK_TEMPLATE)) throw invalid(`Unknown template "${template}"`);
  if (input.copyFrom) {
    const source = await getObject(db, actor, input.copyFrom);
    if (source.type !== input.type) throw invalid(`Only another ${input.type} can be copied`);
    if (db.vocabulary.isDowngrade(source.marking, input.marking)) throw invalid('A copy cannot have a lower marking than its source');
    content = await live.withRoom(source.id, input.type, (doc) => {
      // Comments stay with the original, and rebuilding leaves its editing history behind.
      const copy = new Y.Doc();
      replaceContent(input.type, copy, doc);
      return Y.encodeStateAsUpdate(copy);
    });
  } else {
    content = fitToPlan(input.type, initialContent(input.type, outline), plan);
  }
  const { template: _, copyFrom: __, ...object } = input;
  const created = await db.tx((tx) => createObjectIn(tx, actor, { ...object, data: {}, planId: plan?.id }, content));
  const doc = toDoc([content]);
  await storeIndex(db, actor, created.id, plainText(input.type, doc), referencedIds(input.type, doc));
  return created;
}

/**
 * Stores search text and matches "references" relationships to the content.
 * Returns the IDs whose relationship to the artifact changed.
 */
export async function storeIndex(db: Db, actor: Actor, id: string, text: string, references: string[]): Promise<string[]> {
  return db.tx(async (tx) => {
    await tx.query('select pg_advisory_xact_lock(3)');
    const { rows: own } = await tx.query<{ workspace_id: string }>(
      'update objects set body = $2, content_changed_at = now() where id = $1 and deleted_at is null returning workspace_id',
      // PostgreSQL text cannot hold NUL characters.
      [id, text.slice(0, MAX_INDEXED_TEXT).replaceAll('\0', '')],
    );
    if (!own[0]) return [];
    const removed = await tx.query<{ to_id: string }>(
      `update relationships set removed_at = now(), removed_by = $2
       where kind = 'references' and from_id = $1 and removed_at is null and not (to_id = any($3::uuid[])) returning to_id`,
      [id, actor.id, references],
    );
    // Only items the editor can see are linked, so pasting an ID cannot be used to probe for hidden ones.
    const params: unknown[] = [id, actor.id, references];
    const added = await tx.query<{ to_id: string }>(
      `insert into relationships (kind, from_id, to_id, created_by)
       select 'references', $1::uuid, o.id, $2::uuid from objects o
       where o.id = any($3::uuid[]) and o.id <> $1::uuid and ${visible(db, actor, 'o', params)}
       on conflict do nothing returning to_id`,
      params,
    );
    const ids = (r: { rows: { to_id: string }[] }) => r.rows.map((x) => x.to_id);
    if (added.rows.length + removed.rows.length > 0) {
      await audit(tx, {
        actorId: actor.id,
        action: 'artifact.references_changed',
        workspaceId: own[0].workspace_id,
        resourceType: 'artifact',
        resourceId: id,
        detail: { added: ids(added), removed: ids(removed) },
      });
    }
    return [...ids(added), ...ids(removed)];
  });
}

/** Saves a version under the artifact's current marking. */
export async function recordVersion(db: Db, id: string, data: Uint8Array, contributors: string[], note?: string): Promise<number> {
  return db.tx(async (tx) => {
    const { rows } = await tx.query<{ workspace_id: string; type_key: string; level: Level; caveats: string[] }>(
      'select workspace_id, type_key, level, caveats from objects where id = $1 for update',
      [id],
    );
    const object = rows[0]!;
    const { rows: inserted } = await tx.query<{ version: number }>(
      `insert into artifact_versions (object_id, version, data, level, caveats, contributors, note)
       select $1::uuid, coalesce(max(version), 0) + 1, $2::bytea, $3::text, $4::text[], $5::uuid[], $6::text
       from artifact_versions where object_id = $1::uuid returning version`,
      [id, Buffer.from(data), object.level, object.caveats, contributors, note ?? null],
    );
    await audit(tx, {
      actorId: contributors[0] ?? null,
      action: 'artifact.version_saved',
      workspaceId: object.workspace_id,
      resourceType: object.type_key,
      resourceId: id,
      detail: { version: inserted[0]!.version, contributors },
    });
    return inserted[0]!.version;
  });
}

interface VersionRow {
  version: number;
  level: Level;
  caveats: string[];
  note: string | null;
  created_at: Date;
  authors: string[];
}

export async function getArtifact(db: Queryable, actor: Actor, id: string): Promise<PlanObject & { type: ArtifactKind }> {
  const object = await getObject(db, actor, id);
  const { type } = object;
  if (!isArtifact(type)) throw notFound('Content');
  return { ...object, type };
}

export async function listVersions(db: Queryable, actor: Actor, id: string) {
  await getArtifact(db, actor, id);
  const { rows } = await db.query<VersionRow>(
    `select v.version, v.level, v.caveats, v.note, v.created_at,
       array(select u.display_name from users u where u.id = any(v.contributors) order by 1) as authors
     from artifact_versions v where v.object_id = $1 and v.level = any($2::text[]) and v.caveats <@ $3::text[]
     order by v.version desc`,
    [id, db.vocabulary.levelsUpTo(actor.level), actor.caveats],
  );
  return rows.map((r) => ({
    version: r.version,
    marking: { level: r.level, caveats: r.caveats } satisfies Marking,
    note: r.note,
    authors: r.authors,
    createdAt: r.created_at,
  }));
}

export async function loadVersion(db: Queryable, actor: Actor, id: string, version: number) {
  const { rows } = await db.query<{ data: Uint8Array; level: Level; caveats: string[] }>(
    `select data, level, caveats from artifact_versions
     where object_id = $1 and version = $2 and level = any($3::text[]) and caveats <@ $4::text[]`,
    [id, version, db.vocabulary.levelsUpTo(actor.level), actor.caveats],
  );
  if (!rows[0]) throw notFound('Version');
  return { doc: toDoc([new Uint8Array(rows[0].data)]), marking: { level: rows[0].level, caveats: rows[0].caveats } };
}

export async function versionText(db: Queryable, actor: Actor, id: string, version: number) {
  const object = await getArtifact(db, actor, id);
  const { doc, marking } = await loadVersion(db, actor, id, version);
  return { version, marking, text: plainText(object.type, doc) };
}

export async function restoreVersion(db: Db, actor: Actor, live: Live, id: string, version: number): Promise<void> {
  const object = await getArtifact(db, actor, id);
  await requireItemRole(db, actor, object, 'editor');
  const old = await loadVersion(db, actor, id, version);
  await live.saveVersion(actor, id, object.type, `Before restoring version ${version}`);
  await db.tx(async (tx) => {
    const current = await lockForEdit(tx, actor, id);
    // Restored content must not end up under a lower marking than it had.
    const marking = db.vocabulary.combineMarkings([current.marking, old.marking]);
    if (db.vocabulary.isDowngrade(marking, current.marking)) {
      await saveRevision(tx, actor, current, { ...current, marking }, 'object.updated', `Restored content version ${version}`);
    }
    await audit(tx, {
      actorId: actor.id,
      action: 'artifact.version_restored',
      workspaceId: current.workspaceId,
      resourceType: current.type,
      resourceId: id,
      detail: { version },
    });
  });
  // Anyone not cleared for the restored marking is disconnected before the content reaches the room.
  await live.recheck([id]);
  await live.edit(actor, id, object.type, (doc) => replaceContent(object.type, doc, old.doc));
}
