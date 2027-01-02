/**
 * What the API returns, as it arrives over the wire: times are ISO 8601 strings.
 * The server's own test suite checks at compile time that its handlers return exactly these shapes.
 */
import type {
  Marking,
  ObjectData,
  Opinion,
  PlanRole,
  ProcessDef,
  ReviewState,
  StepStatus,
  VocabularyData,
  WorkspaceKind,
  WorkspaceRole,
} from '@military/domain';

/** A time as an ISO 8601 string. */
export type Timestamp = string;

/** Returned by changes that have nothing else to report. */
export interface Ok {
  ok: true;
}

// People and access

/** A person with their access. `GET /me` returns the signed-in one; system administrators can list everyone. */
export interface User extends Marking {
  id: string;
  subject: string;
  displayName: string;
  isSystemAdmin: boolean;
  isSecurityOfficer: boolean;
}
/** The signed-in person. */
export type Me = User;
export interface SessionInfo {
  idleExpiresAt: Timestamp | null;
  expiresAt: Timestamp | null;
  idleMinutes: number | null;
  previousSignInAt: Timestamp | null;
}
/** How people sign in (`GET /auth/config`): development sign-in picks a user; single sign-on uses the session cookie. */
export interface AuthSettings {
  mode: 'dev' | 'oidc';
  notice: string | null;
}
export interface UserName {
  subject: string;
  displayName: string;
}
/** A person as administrators see them (`GET /admin/people`). */
export interface AdminPerson extends Marking {
  id: string;
  subject: string;
  displayName: string;
  email: string | null;
  isSystemAdmin: boolean;
  isSecurityOfficer: boolean;
  disabled: boolean;
  lastSignInAt: Timestamp | null;
  openSessions: number;
  workspaces: { id: string; name: string; role: WorkspaceRole }[];
}
export interface Caveat {
  name: string;
  description: string;
  inUse: boolean;
}

// Workspaces

export interface Workspace {
  id: string;
  parentId: string | null;
  name: string;
  kind: WorkspaceKind;
  allowSelfApproval: boolean;
  /** Null where the caller is not a member but has a plan in the workspace shared with them, and sees only that. */
  role: WorkspaceRole | null;
}
export interface AdminWorkspace {
  id: string;
  parentId: string | null;
  name: string;
  kind: WorkspaceKind;
  allowSelfApproval: boolean;
  /** The caller's own role; null for a system administrator who is not a member. */
  role: WorkspaceRole | null;
  members: number;
  admins: UserName[];
}
export interface Member {
  userId: string;
  subject: string;
  displayName: string;
  role: WorkspaceRole;
}
/** A planning process a workspace can use; `workspaceId` is null for built-in ones. */
export type AvailableProcess = ProcessDef & { workspaceId: string | null };

// Plan items

export interface PlanObject {
  id: string;
  workspaceId: string;
  /** The plan the item belongs to, whose sharing decides who may see it; a plan's is its own ID. Null for items in no plan. */
  planId: string | null;
  type: string;
  title: string;
  data: ObjectData;
  marking: Marking;
  revision: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}
export interface Revision {
  revision: number;
  title: string;
  data: ObjectData;
  marking: Marking;
  author: string;
  createdAt: Timestamp;
  note: string | null;
}
export interface Relationship {
  id: string;
  kind: string;
  from: string;
  to: string;
}
export interface Related {
  id: string;
  kind: string;
  direction: 'in' | 'out';
  object: PlanObject;
}
export interface Impact {
  affected: { depth: number; via: { kind: string; objectId: string }; object: PlanObject }[];
  notice: string;
}

// Live content

export interface Version {
  version: number;
  marking: Marking;
  note: string | null;
  authors: string[];
  createdAt: Timestamp;
}
export interface VersionText {
  version: number;
  marking: Marking;
  text: string;
}
export interface TileSource {
  /** A URL template containing {z}, {x} and {y}. */
  url: string;
  attribution: string;
  maxZoom: number;
}
export interface MapSettings {
  tiles: TileSource | null;
}
export interface LiveTicket {
  ticket: string;
}
/** How many sessions `POST /users/:id/sessions/end` ended. */
export interface SessionsEnded {
  ended: number;
}

// Comments and inbox

export interface Comment {
  id: string;
  threadId: string | null;
  kind: 'comment' | 'decision';
  body: string;
  quote: string | null;
  anchor: string | null;
  marking: Marking;
  author: string;
  createdAt: Timestamp;
  resolvedAt: Timestamp | null;
  resolvedBy: string | null;
}
export interface Created {
  id: string;
}
export interface Notification {
  id: string;
  reason: 'mention' | 'reply' | 'review_requested' | 'decided' | 'changed';
  /** For review notices: submitted, approved, sent_back, revoked or changed. */
  event: string | null;
  /** For review notices, the plan the item was reviewed in. */
  planId: string | null;
  read: boolean;
  /** Missing when a change notice cannot say who made the change. */
  author: string | null;
  body: string;
  marking: Marking;
  createdAt: Timestamp;
  object: { id: string; workspaceId: string; title: string; marking: Marking };
}

// Plans

export type ApprovalState = 'draft' | 'in_review' | 'approved' | 'changes_requested' | 'revoked';
export interface PlanStep {
  key: string;
  status: StepStatus;
}
export interface PlanSummary {
  plan: PlanObject;
  approval: ApprovalState;
  process: { key: string; label: string };
  steps: (PlanStep & { label: string })[];
}
/** An item in a plan. Each slot it fills is a separate entry; `slot` is null for an item that fills none. */
export interface PlanOutput {
  slot: string | null;
  relationshipId: string;
  object: PlanObject;
}
/** The copy of a process a plan follows. Copies made before `builtIn` was recorded lack it. */
export type PlanProcess = Omit<AvailableProcess, 'builtIn'> & { builtIn?: boolean };
export interface PlanView {
  plan: PlanObject;
  process: PlanProcess;
  steps: PlanStep[];
  outputs: PlanOutput[];
  /** What each step action would do: how many items it would add to which matrix. */
  actions: { step: string; key: string; matrix: string | null; pending: number }[];
}
export interface ActionResult {
  matrix: string;
  added: number;
}

// Review and approval

export interface PlanPerson {
  userId: string;
  subject: string;
  displayName: string;
  role: PlanRole;
}
export interface Review {
  id: string;
  planId: string;
  objectId: string;
  state: ReviewState;
  revision: number;
  contentVersion: number | null;
  marking: Marking;
  note: string | null;
  submittedBy: { id: string; name: string };
  submittedAt: Timestamp;
  approver: { id: string; name: string };
  decidedBy: { id: string; name: string } | null;
  decidedAt: Timestamp | null;
  reason: string | null;
  opinions: { userId: string; name: string; opinion: Opinion; comment: string | null; at: Timestamp }[];
  changed: boolean;
  /** What changed: the item itself, how many items it depends on, and for the plan, how many baseline items. */
  changes: { item: boolean; dependencies: number; baseline: number };
}
export type BaselineState = 'unchanged' | 'changed' | 'removed' | 'added' | 'not_in_baseline';
export interface ReviewChanges {
  reviewId: string;
  type: string;
  since: Timestamp;
  item: {
    changed: boolean;
    /** Null when the earlier revision is marked above the reader's access. */
    fields: { field: string; before: unknown; after: unknown }[] | null;
    /** Null when the content did not change, or the earlier version cannot be shown. */
    content: { op: 'same' | 'added' | 'removed'; text: string }[] | null;
  };
  dependencies: { object: PlanObject; changedAt: Timestamp; via: { kind: string; via: string } }[];
  baseline: { slot: string | null; state: BaselineState; object: PlanObject }[] | null;
  notice: string;
}
export interface Waiting {
  reviewId: string;
  as: 'approver' | 'reviewer';
  submittedBy: string;
  submittedAt: Timestamp;
  marking: Marking;
  plan: { id: string; title: string };
  object: { id: string; title: string; workspaceId: string; marking: Marking };
}

// Audit

export interface AuditEvent {
  id: number;
  at: Timestamp;
  actor: UserName | null;
  action: string;
  workspace: { id: string; name: string | null } | null;
  resourceType: string;
  resourceId: string;
  detail: Record<string, unknown>;
}
export interface AuditPage {
  events: AuditEvent[];
  /** Titles of the items the reader can see, by ID. */
  titles: Record<string, { title: string; type: string }>;
  /** Display names by user ID. */
  people: Record<string, string>;
}
/** An event in one workspace's log (`GET /workspaces/:id/audit`), with the actor's display name. */
export interface WorkspaceAuditEvent {
  id: number;
  at: Timestamp;
  actor: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  detail: Record<string, unknown>;
}
export interface AuditVerification {
  ok: boolean;
  checked: number;
  firstBadId?: string;
}

// Sharing

/** One entry in a plan's sharing list. Through a workspace, each member gets at most their own workspace role. */
export interface Grant {
  id: string;
  kind: 'user' | 'group' | 'workspace';
  granteeId: string;
  name: string;
  /** A person's ID, or for a workspace how its members' roles are limited. */
  detail: string | null;
  role: WorkspaceRole;
}
/** Who a plan is shared with, everyone it reaches, and the caller's own role in it. */
export interface PlanSharing {
  planId: string;
  role: WorkspaceRole;
  grants: Grant[];
  people: (UserName & { userId: string; role: WorkspaceRole })[];
}
export interface ShareCandidates {
  people: UserName[];
  groups: { id: string; name: string }[];
  workspaces: { id: string; name: string }[];
}
/** A named set of people in an organisation, to share plans with. */
export interface Group {
  id: string;
  orgId: string;
  name: string;
  members: UserName[];
  /** Whether the caller administers the organisation and so manages its groups. */
  canManage: boolean;
}
/** The caller's role for an item: from its plan, or for an item in no plan, its workspace. */
export interface ItemRole {
  role: WorkspaceRole;
}

/** The server's vocabulary: its levels, built-in types, relationships, processes, workspace kinds and templates. */
export type Vocabulary = VocabularyData;
