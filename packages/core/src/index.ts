/**
 * The services behind the API, with no web framework: each takes a database and the acting person, checks their
 * access, and does the work. Use them to build your own server, jobs or tools on the same rules.
 *
 * Every query that returns plan items goes through `visible()`, and every change is written to the audit log.
 * The installation's terms come from the vocabulary given to `connect`, MILITARY unless another is given.
 */
export { type ConnectOptions, type Db, type Queryable, connect, migrate } from './db.ts';
export { type UndefinedTerm, requireDefinedTerms, undefinedTerms } from './terms.ts';
export {
  type Actor,
  type Role,
  canSee,
  itemRole,
  planRole,
  plansSharedWith,
  requireManaged,
  requireItemRole,
  requireMarkingAccess,
  requireRole,
  requireSystemAdmin,
  requireWorkspaceAccess,
  visible,
} from './access.ts';
export { ApiError, conflict, forbidden, invalid, notFound } from './errors.ts';
export { type AuditEntry, audit, listAudit, verifyAudit } from './audit.ts';
export { type LiveSocket, type Logger, Live, frame } from './live.ts';
export { createLive } from './setup.ts';
export { type ExportFile, exportArtifact } from './export.ts';
export { type DiffLine, lineDiff } from './diff.ts';
export {
  type EndReason,
  type OpenSession,
  type SessionTimes,
  endSession,
  endUserSessions,
  findSession,
  hashOf,
  newSecret,
  sessionOpen,
  startSession,
  touchSession,
} from './sessions.ts';
export { findUser, findUserById, toActor, userForIdentity } from './users.ts';

export * as admin from './admin.ts';
export * as artifacts from './artifacts.ts';
export * as auditLog from './auditlog.ts';
export * as comments from './comments.ts';
export * as objects from './objects.ts';
export * as plans from './plans.ts';
export * as processes from './processes.ts';
export * as relationships from './relationships.ts';
export * as reviews from './reviews.ts';
export * as sharing from './sharing.ts';
export * as workspaces from './workspaces.ts';
