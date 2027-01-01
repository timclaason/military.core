/** Browser sessions. The browser holds a random ID (in a cookie, for the server app); the database holds only its hash. */
import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from './db.ts';

export interface SessionTimes {
  idleMinutes: number;
  maxHours: number;
}

export type EndReason = 'signed_out' | 'idle' | 'expired' | 'disabled' | 'ended_by_admin';

export const newSecret = () => randomBytes(32).toString('base64url');
export const hashOf = (secret: string) => createHash('sha256').update(secret).digest();

export async function startSession(db: Queryable, userId: string, idToken: string | undefined, times: SessionTimes): Promise<string> {
  const secret = newSecret();
  await db.query(
    `insert into sessions (id_hash, user_id, idle_expires_at, expires_at, id_token)
     values ($1, $2, least(now() + $3::float8 * interval '1 minute', now() + $4::float8 * interval '1 hour'), now() + $4::float8 * interval '1 hour', $5)`,
    [hashOf(secret), userId, times.idleMinutes, times.maxHours, idToken ?? null],
  );
  return secret;
}

export interface OpenSession {
  hash: Buffer;
  userId: string;
  idleExpiresAt: Date;
  expiresAt: Date;
}

/**
 * The session for a cookie, if it is still open. A session past either limit is ended here, so the reason is
 * recorded once. Returns the reason when it was ended by this call, for the audit log.
 */
export async function findSession(db: Queryable, secret: string): Promise<{ session?: OpenSession; ended?: { userId: string; reason: EndReason } }> {
  const hash = hashOf(secret);
  const { rows } = await db.query<{ user_id: string; idle_expires_at: Date; expires_at: Date; ended_at: Date | null; idle: boolean; expired: boolean }>(
    `select user_id, idle_expires_at, expires_at, ended_at, idle_expires_at <= now() as idle, expires_at <= now() as expired
     from sessions where id_hash = $1`,
    [hash],
  );
  const row = rows[0];
  if (!row || row.ended_at) return {};
  if (row.idle || row.expired) {
    const reason: EndReason = row.expired ? 'expired' : 'idle';
    const ended = await db.query(`update sessions set ended_at = now(), ended_reason = $2 where id_hash = $1 and ended_at is null returning 1`, [hash, reason]);
    return ended.rows.length > 0 ? { ended: { userId: row.user_id, reason } } : {};
  }
  return { session: { hash, userId: row.user_id, idleExpiresAt: row.idle_expires_at, expiresAt: row.expires_at } };
}

/** Whether a session is still open, for live connections that outlast the request that opened them. */
export async function sessionOpen(db: Queryable, hash: Buffer): Promise<boolean> {
  const { rows } = await db.query(
    'select 1 from sessions where id_hash = $1 and ended_at is null and idle_expires_at > now() and expires_at > now()',
    [hash],
  );
  return rows.length > 0;
}

/** Pushes back the idle limit after the person did something. Returns the new limits. */
export async function touchSession(db: Queryable, hash: Buffer, times: SessionTimes) {
  const { rows } = await db.query<{ idle_expires_at: Date; expires_at: Date }>(
    `update sessions set last_seen_at = now(), idle_expires_at = least(now() + $2::float8 * interval '1 minute', expires_at)
     where id_hash = $1 and ended_at is null returning idle_expires_at, expires_at`,
    [hash, times.idleMinutes],
  );
  return rows[0] && { idleExpiresAt: rows[0].idle_expires_at, expiresAt: rows[0].expires_at };
}

/** Ends one session, returning its ID token so the identity provider can be asked to end its session too. */
export async function endSession(db: Queryable, hash: Buffer, reason: EndReason): Promise<{ userId: string; idToken: string | null } | undefined> {
  const { rows } = await db.query<{ user_id: string; id_token: string | null }>(
    'select user_id, id_token from sessions where id_hash = $1 and ended_at is null',
    [hash],
  );
  if (!rows[0]) return undefined;
  const ended = await db.query(
    'update sessions set ended_at = now(), ended_reason = $2, id_token = null where id_hash = $1 and ended_at is null returning 1',
    [hash, reason],
  );
  return ended.rows.length > 0 ? { userId: rows[0].user_id, idToken: rows[0].id_token } : undefined;
}

export async function endUserSessions(db: Queryable, userId: string, reason: EndReason): Promise<number> {
  const { rows } = await db.query(
    `update sessions set ended_at = now(), ended_reason = $2, id_token = null where user_id = $1 and ended_at is null returning 1`,
    [userId, reason],
  );
  return rows.length;
}
