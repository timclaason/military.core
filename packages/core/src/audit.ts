import { createHash } from 'node:crypto';
import type { Queryable } from './db.ts';

export interface AuditEntry {
  actorId: string | null;
  action: string;
  workspaceId?: string | null;
  resourceType: string;
  resourceId: string;
  /** Never put titles or content here: audit readers may not be cleared for the item. */
  detail?: Record<string, unknown>;
}

interface AuditRow {
  id: string | number;
  at: Date;
  actor_id: string | null;
  action: string;
  workspace_id: string | null;
  resource_type: string;
  resource_id: string;
  detail: string;
  previous_hash: string;
  hash: string;
}

const digest = (previous: string, row: Omit<AuditRow, 'id' | 'previous_hash' | 'hash'>) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        previous,
        row.at.toISOString(),
        row.actor_id,
        row.action,
        row.workspace_id,
        row.resource_type,
        row.resource_id,
        row.detail,
      ]),
    )
    .digest('hex');

/** Call last in a transaction: it holds a global lock until commit to keep the hash chain in order. */
export async function audit(tx: Queryable, entry: AuditEntry): Promise<void> {
  await tx.query('select pg_advisory_xact_lock(2)');
  const { rows } = await tx.query<{ hash: string }>('select hash from audit_events order by id desc limit 1');
  const previous = rows[0]?.hash ?? '';
  const row = {
    at: new Date(),
    actor_id: entry.actorId,
    action: entry.action,
    workspace_id: entry.workspaceId ?? null,
    resource_type: entry.resourceType,
    resource_id: entry.resourceId,
    detail: JSON.stringify(entry.detail ?? {}),
  };
  await tx.query(
    `insert into audit_events
       (at, actor_id, action, workspace_id, resource_type, resource_id, detail, previous_hash, hash)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      row.at.toISOString(),
      row.actor_id,
      row.action,
      row.workspace_id,
      row.resource_type,
      row.resource_id,
      row.detail,
      previous,
      digest(previous, row),
    ],
  );
}

/** Recomputes the chain. Detects edits and mid-chain deletions, but not removal of the newest events. */
export async function verifyAudit(db: Queryable): Promise<{ ok: boolean; checked: number; firstBadId?: string }> {
  let previous = '';
  let after = '0';
  let checked = 0;
  for (;;) {
    const { rows } = await db.query<AuditRow>('select * from audit_events where id > $1 order by id limit 1000', [after]);
    if (rows.length === 0) return { ok: true, checked };
    for (const row of rows) {
      if (row.previous_hash !== previous || row.hash !== digest(previous, row)) {
        return { ok: false, checked, firstBadId: String(row.id) };
      }
      previous = row.hash;
      after = String(row.id);
      checked += 1;
    }
  }
}

export async function listAudit(db: Queryable, workspaceId: string, before: number | undefined, limit: number) {
  const { rows } = await db.query<AuditRow & { actor: string | null }>(
    `select a.*, u.display_name as actor from audit_events a left join users u on u.id = a.actor_id
     where a.workspace_id = $1 and ($2::bigint is null or a.id < $2::bigint) order by a.id desc limit $3`,
    [workspaceId, before ?? null, limit],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    at: r.at,
    actor: r.actor,
    action: r.action,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    detail: JSON.parse(r.detail) as Record<string, unknown>,
  }));
}
