/**
 * Every REST route: its method, path, the schemas that check what it accepts, and what it returns. The server
 * registers its routes from this table and the client sends requests through it, so both sides agree on each one.
 *
 * A route names its schemas by their keys in schemas.ts rather than holding them, so a browser client that imports
 * this table does not load Zod. Paths are under API_PREFIX, except those starting /auth/ or /dev/, which are served
 * at the root.
 */
import type { ObjectType } from '@military/domain';
import type * as R from './responses.ts';
import type { Body, ParsedBody, ParsedParams, ParsedQuery, Params, Query, bodies, params, queries } from './schemas.ts';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

declare const RESPONSE: unique symbol;
/** Carries a route's response type. It holds nothing at run time. */
export interface Returns<T> {
  readonly [RESPONSE]?: T;
}
/** Names a route's response type: `returns<PlanObject>()`. */
export const returns = <T>(): Returns<T> => ({});

/** A file such as an export, fetched with the client's `download`. */
export interface FileResponse {
  readonly file: true;
}

/** The names of the parameters in a path such as `/plans/:id/steps/:step`. */
export type PathParams<P extends string> = P extends `${string}:${infer K}/${infer Rest}`
  ? K | PathParams<`/${Rest}`>
  : P extends `${string}:${infer K}`
    ? K
    : never;

type ParamsKey = keyof typeof params;
type QueryKey = keyof typeof queries;
type BodyKey = keyof typeof bodies;

export interface Route<
  M extends Method = Method,
  P extends string = string,
  Pa extends ParamsKey | undefined = ParamsKey | undefined,
  Q extends QueryKey | undefined = QueryKey | undefined,
  B extends BodyKey | undefined = BodyKey | undefined,
  T = unknown,
> {
  /** The route's key in {@link routes}, set by {@link defineRoutes}; also its OpenAPI operation ID. */
  readonly name: string;
  readonly method: M;
  readonly path: P;
  readonly params: Pa;
  readonly query: Q;
  readonly body: B;
  /** 201 for routes that create something; otherwise 200. */
  readonly status: 200 | 201;
  readonly description: string | undefined;
  readonly returns: Returns<T>;
}

/** What a route returns, as it arrives over the wire. */
export type ResponseOf<Rt extends Route> = Rt extends Route<Method, string, ParamsKey | undefined, QueryKey | undefined, BodyKey | undefined, infer T> ? T : never;

type Part<Name extends string, T, Required extends boolean> = Required extends true ? { [K in Name]: T } : { [K in Name]?: T };
type Optional<T> = object extends T ? true : false;

/** What a client sends to a route: its path parameters, query string and body, each where the route has one. */
export type RouteInput<Rt extends Route> = (Rt['params'] extends ParamsKey ? { params: Params<Rt['params']> } : unknown) &
  (Rt['query'] extends QueryKey ? Part<'query', Query<Rt['query']>, Optional<Query<Rt['query']>> extends true ? false : true> : unknown) &
  (Rt['body'] extends BodyKey ? Part<'body', Body<Rt['body']>, Optional<Body<Rt['body']>> extends true ? false : true> : unknown);

/** A request as the server receives it once validated, in Fastify's terms. */
export interface RouteRequest<Rt extends Route> {
  Params: Rt['params'] extends ParamsKey ? ParsedParams<Rt['params']> : unknown;
  Querystring: Rt['query'] extends QueryKey ? ParsedQuery<Rt['query']> : unknown;
  Body: Rt['body'] extends BodyKey ? ParsedBody<Rt['body']> : unknown;
}

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** Fails to compile when a path's parameters and its params schema disagree. */
type ParamsMatch<P extends string, Pa> = [PathParams<P>] extends [never]
  ? Pa extends undefined
    ? unknown
    : { params: `${P} has no parameters` }
  : Pa extends ParamsKey
    ? Equal<keyof Params<Pa>, PathParams<P>> extends true
      ? unknown
      : { params: `the params schema must have exactly: ${PathParams<P>}` }
    : { params: `name a params schema for: ${PathParams<P>}` };

interface Spec<M extends Method, P extends string, Pa, Q, B, T> {
  method: M;
  path: P;
  params?: Pa;
  query?: Q;
  body?: B;
  status?: 201;
  description?: string;
  returns: Returns<T>;
}

/**
 * Declares a route. It fails to compile when the path's parameters and its params schema disagree. Give the result
 * a name with {@link defineRoutes}.
 */
export function route<
  const M extends Method,
  const P extends string,
  T,
  const Pa extends ParamsKey | undefined = undefined,
  const Q extends QueryKey | undefined = undefined,
  const B extends BodyKey | undefined = undefined,
>(spec: Spec<M, P, Pa, Q, B, T> & ParamsMatch<P, Pa>): Route<M, P, Pa, Q, B, T> {
  return {
    name: '',
    method: spec.method,
    path: spec.path,
    params: spec.params as Pa,
    query: spec.query as Q,
    body: spec.body as B,
    status: spec.status ?? 200,
    description: spec.description,
    returns: spec.returns,
  };
}

/** Names each route by its key, which becomes its OpenAPI operation ID. */
export function defineRoutes<T extends Record<string, Route>>(table: T): { readonly [K in keyof T]: T[K] } {
  return Object.freeze(Object.fromEntries(Object.entries(table).map(([name, r]) => [name, Object.freeze({ ...r, name })]))) as never;
}

export const routes = defineRoutes({
  // Signing in
  authConfig: route({ method: 'GET', path: '/auth/config', returns: returns<R.AuthSettings>(), description: 'How people sign in. Needs no sign-in.' }),
  logout: route({ method: 'POST', path: '/auth/logout', returns: returns<{ redirect: string }>(), description: 'Ends the session, with single sign-on' }),
  devUsers: route({ method: 'GET', path: '/dev/users', returns: returns<R.UserName[]>(), description: 'The people to sign in as, with development sign-in' }),

  // People and access
  me: route({ method: 'GET', path: '/me', returns: returns<R.Me>() }),
  session: route({
    method: 'GET',
    path: '/session',
    returns: returns<R.SessionInfo>(),
    description: 'When the session ends, and when the person last signed in before this time',
  }),
  sessionActivity: route({
    method: 'POST',
    path: '/session/activity',
    returns: returns<R.SessionInfo>(),
    description: 'Keeps the session open while the person is using the app',
  }),
  users: route({ method: 'GET', path: '/users', returns: returns<R.User[]>() }),
  people: route({
    method: 'GET',
    path: '/admin/people',
    query: 'people',
    returns: returns<R.AdminPerson[]>(),
    description: 'Everyone, with their access, roles, workspaces and sessions. For system administrators and security officers.',
  }),
  directory: route({
    method: 'GET',
    path: '/directory',
    query: 'directory',
    returns: returns<R.UserName[]>(),
    description: 'Finds people by name, ID or email, for administrators adding members. Names and IDs only.',
  }),
  setClearance: route({
    method: 'PUT',
    path: '/users/:id/clearance',
    params: 'id',
    body: 'clearance',
    returns: returns<R.Ok>(),
    description: "Sets someone's clearance and caveats. Security officers only, never above their own.",
  }),
  setRoles: route({
    method: 'PUT',
    path: '/users/:id/roles',
    params: 'id',
    body: 'roles',
    returns: returns<R.Ok>(),
    description: "Sets someone's system roles. System administrators only.",
  }),
  setDisabled: route({
    method: 'PUT',
    path: '/users/:id/disabled',
    params: 'id',
    body: 'disabled',
    returns: returns<R.Ok>(),
    description: 'Disables or enables a person. Disabling ends their sessions at once.',
  }),
  endSessions: route({
    method: 'POST',
    path: '/users/:id/sessions/end',
    params: 'id',
    body: 'reasoned',
    returns: returns<R.SessionsEnded>(),
    description: "Ends all of someone's sessions. They can sign in again.",
  }),
  caveats: route({ method: 'GET', path: '/caveats', returns: returns<R.Caveat[]>(), description: 'The caveats people can be granted' }),
  addCaveat: route({ method: 'POST', path: '/caveats', body: 'caveat', status: 201, returns: returns<R.Caveat>() }),
  removeCaveat: route({ method: 'DELETE', path: '/caveats/:name', params: 'caveat', returns: returns<R.Ok>() }),

  // Workspaces
  workspaces: route({ method: 'GET', path: '/workspaces', returns: returns<R.Workspace[]>() }),
  createWorkspace: route({ method: 'POST', path: '/workspaces', body: 'workspace', status: 201, returns: returns<R.Workspace>() }),
  adminWorkspaces: route({
    method: 'GET',
    path: '/admin/workspaces',
    returns: returns<R.AdminWorkspace[]>(),
    description: 'The workspaces you administer; every workspace for a system administrator',
  }),
  members: route({ method: 'GET', path: '/workspaces/:id/members', params: 'id', returns: returns<R.Member[]>() }),
  setMember: route({
    method: 'PUT',
    path: '/workspaces/:id/members',
    params: 'id',
    body: 'member',
    returns: returns<R.Ok>(),
    description: 'Sets a role, or removes the member if role is null',
  }),
  setWorkspaceSettings: route({
    method: 'PUT',
    path: '/workspaces/:id/settings',
    params: 'id',
    body: 'settings',
    returns: returns<R.Ok>(),
    description: 'allowSelfApproval lets the person who submitted an item approve it',
  }),
  types: route({ method: 'GET', path: '/workspaces/:id/types', params: 'id', returns: returns<ObjectType[]>() }),
  saveType: route({
    method: 'PUT',
    path: '/workspaces/:id/types/:key',
    params: 'keyed',
    body: 'type',
    returns: returns<ObjectType>(),
    description: 'Creates a type when expectedVersion is 0',
  }),
  processes: route({ method: 'GET', path: '/workspaces/:id/processes', params: 'id', returns: returns<R.AvailableProcess[]>() }),
  saveProcess: route({
    method: 'PUT',
    path: '/workspaces/:id/processes/:key',
    params: 'keyed',
    body: 'process',
    returns: returns<R.AvailableProcess>(),
    description: 'Creates a planning process when expectedVersion is 0. Workspaces below this one can use it too.',
  }),

  // Audit
  workspaceAudit: route({
    method: 'GET',
    path: '/workspaces/:id/audit',
    params: 'id',
    query: 'workspaceAudit',
    returns: returns<R.WorkspaceAuditEvent[]>(),
  }),
  audit: route({
    method: 'GET',
    path: '/admin/audit',
    query: 'audit',
    returns: returns<R.AuditPage>(),
    description: "Audit events, newest first. System administrators read all; workspace admins read their workspaces'. Titles only for items the reader can see.",
  }),
  auditActions: route({
    method: 'GET',
    path: '/admin/audit/actions',
    returns: returns<string[]>(),
    description: 'The actions in the audit events the reader may read',
  }),
  verifyAudit: route({ method: 'GET', path: '/audit/verify', returns: returns<R.AuditVerification>() }),

  // Plan items
  objects: route({ method: 'GET', path: '/objects', query: 'objects', returns: returns<R.PlanObject[]>() }),
  createObject: route({ method: 'POST', path: '/objects', body: 'createObject', status: 201, returns: returns<R.PlanObject>() }),
  object: route({ method: 'GET', path: '/objects/:id', params: 'id', returns: returns<R.PlanObject>() }),
  updateObject: route({
    method: 'PATCH',
    path: '/objects/:id',
    params: 'id',
    body: 'updateObject',
    returns: returns<R.PlanObject>(),
    description: 'data, when given, replaces all field values',
  }),
  deleteObject: route({ method: 'DELETE', path: '/objects/:id', params: 'id', query: 'deleteObject', returns: returns<R.Ok>() }),
  revisions: route({ method: 'GET', path: '/objects/:id/revisions', params: 'id', returns: returns<R.Revision[]>() }),
  restoreRevision: route({ method: 'POST', path: '/objects/:id/restore', params: 'id', body: 'restore', returns: returns<R.PlanObject>() }),
  relationships: route({ method: 'GET', path: '/objects/:id/relationships', params: 'id', returns: returns<R.Related[]>() }),
  impact: route({ method: 'GET', path: '/objects/:id/impact', params: 'id', returns: returns<R.Impact>() }),
  createRelationship: route({ method: 'POST', path: '/relationships', body: 'relationship', status: 201, returns: returns<R.Relationship>() }),
  removeRelationship: route({ method: 'DELETE', path: '/relationships/:id', params: 'id', returns: returns<R.Ok>() }),

  // Plans
  plans: route({
    method: 'GET',
    path: '/plans',
    query: 'plans',
    returns: returns<R.PlanSummary[]>(),
    description: "The workspace's plans, with each step's status",
  }),
  plan: route({
    method: 'GET',
    path: '/plans/:id',
    params: 'id',
    returns: returns<R.PlanView>(),
    description: 'A plan with its process, step status and the items you can see in its slots',
  }),
  addToPlan: route({
    method: 'POST',
    path: '/plans/:id/items',
    params: 'id',
    body: 'addItem',
    status: 201,
    returns: returns<R.PlanOutput>(),
    description: 'Puts an existing item in the plan, and into one of its slots if a slot is given',
  }),
  createInPlan: route({
    method: 'POST',
    path: '/plans/:id/items/new',
    params: 'id',
    body: 'newItem',
    status: 201,
    returns: returns<R.PlanOutput>(),
    description: "Creates an item in the plan: of a type, or from a slot's recipe and into that slot",
  }),
  removeFromSlot: route({
    method: 'DELETE',
    path: '/plans/:id/items/:relationshipId',
    params: 'planItem',
    returns: returns<R.Ok>(),
    description: 'Takes an item out of a slot without deleting it. It stays in the plan.',
  }),
  removeFromPlan: route({
    method: 'DELETE',
    path: '/plans/:id/contents/:objectId',
    params: 'planContent',
    returns: returns<R.Ok>(),
    description: 'Takes an item out of the plan and all its slots, without deleting it',
  }),
  runAction: route({
    method: 'POST',
    path: '/plans/:id/steps/:step/actions/:action',
    params: 'action',
    returns: returns<R.ActionResult>(),
    description: "Runs one of a step's actions, such as adding the plan's courses of action to its comparison",
  }),
  setStepStatus: route({ method: 'PUT', path: '/plans/:id/steps/:step', params: 'step', body: 'stepStatus', returns: returns<R.Ok>() }),

  // Review and approval
  planPeople: route({ method: 'GET', path: '/plans/:id/people', params: 'id', returns: returns<R.PlanPerson[]>() }),
  setPlanPerson: route({
    method: 'PUT',
    path: '/plans/:id/people',
    params: 'id',
    body: 'person',
    returns: returns<R.Ok>(),
    description: 'Names an owner, reviewer or approver, or removes them. One approver per plan.',
  }),
  reviews: route({
    method: 'GET',
    path: '/plans/:id/reviews',
    params: 'id',
    query: 'reviews',
    returns: returns<R.Review[]>(),
    description: "Reviews of the plan's items, newest first",
  }),
  submit: route({
    method: 'POST',
    path: '/plans/:id/reviews',
    params: 'id',
    body: 'submit',
    status: 201,
    returns: returns<R.Review>(),
    description: "Submits the plan, or an item in it, to the plan's approver",
  }),
  setOpinion: route({
    method: 'PUT',
    path: '/reviews/:id/opinion',
    params: 'id',
    body: 'opinion',
    returns: returns<R.Review>(),
    description: "A reviewer's concurrence",
  }),
  decide: route({
    method: 'POST',
    path: '/reviews/:id/decision',
    params: 'id',
    body: 'decision',
    returns: returns<R.Review>(),
    description: 'The approver approves or sends back. Sending back needs a reason.',
  }),
  withdraw: route({
    method: 'POST',
    path: '/reviews/:id/withdraw',
    params: 'id',
    body: 'withdraw',
    returns: returns<R.Review>(),
    description: 'Withdraws a submission, or an approval (which needs a reason)',
  }),
  reviewChanges: route({
    method: 'GET',
    path: '/reviews/:id/changes',
    params: 'id',
    returns: returns<R.ReviewChanges>(),
    description: 'What changed since the item was submitted: its fields and content, what it depends on, and for the plan, its baseline',
  }),
  waiting: route({
    method: 'GET',
    path: '/reviews/waiting',
    returns: returns<R.Waiting[]>(),
    description: 'Reviews in progress that need you, as approver or as a reviewer who has not given an opinion',
  }),

  // Sharing
  sharing: route({
    method: 'GET',
    path: '/plans/:id/sharing',
    params: 'id',
    returns: returns<R.PlanSharing>(),
    description: 'Who the plan is shared with, everyone it reaches, and your own role in it',
  }),
  share: route({
    method: 'PUT',
    path: '/plans/:id/sharing',
    params: 'id',
    body: 'share',
    returns: returns<R.Ok>(),
    description: "Shares the plan with a person, group or workspace in its organisation, or stops sharing with them. For the plan's managers.",
  }),
  shareCandidates: route({
    method: 'GET',
    path: '/plans/:id/sharing/candidates',
    params: 'id',
    query: 'candidates',
    returns: returns<R.ShareCandidates>(),
    description: "People, groups and workspaces in the plan's organisation to share it with",
  }),
  groups: route({ method: 'GET', path: '/groups', query: 'groups', returns: returns<R.Group[]>(), description: "An organisation's groups" }),
  createGroup: route({ method: 'POST', path: '/groups', body: 'group', status: 201, returns: returns<R.Group>() }),
  setGroupMember: route({ method: 'PUT', path: '/groups/:id/members', params: 'id', body: 'groupMember', returns: returns<R.Ok>() }),
  deleteGroup: route({ method: 'DELETE', path: '/groups/:id', params: 'id', returns: returns<R.Ok>() }),
  itemRole: route({
    method: 'GET',
    path: '/objects/:id/role',
    params: 'id',
    returns: returns<R.ItemRole>(),
    description: 'Your role for the item: from its plan, or for an item in no plan, its workspace',
  }),

  // Live content
  liveTicket: route({
    method: 'POST',
    path: '/live/ticket',
    returns: returns<R.LiveTicket>(),
    description: 'A single-use ticket for the live editing socket (see protocol.ts)',
  }),
  mapSettings: route({ method: 'GET', path: '/map-settings', returns: returns<R.MapSettings>() }),
  vocabulary: route({
    method: 'GET',
    path: '/vocabulary',
    returns: returns<R.Vocabulary>(),
    description: "The installation's levels, item types, relationships, processes, workspace kinds and templates",
  }),
  createArtifact: route({
    method: 'POST',
    path: '/artifacts',
    body: 'artifact',
    status: 201,
    returns: returns<R.PlanObject>(),
    description: 'Creates a document, spreadsheet or map from a template or a copy',
  }),
  exportArtifact: route({ method: 'GET', path: '/artifacts/:id/export', params: 'id', query: 'export', returns: returns<FileResponse>() }),
  versions: route({ method: 'GET', path: '/artifacts/:id/versions', params: 'id', returns: returns<R.Version[]>() }),
  saveVersion: route({ method: 'POST', path: '/artifacts/:id/versions', params: 'id', body: 'version', status: 201, returns: returns<R.Ok>() }),
  versionText: route({
    method: 'GET',
    path: '/artifacts/:id/versions/:version',
    params: 'version',
    returns: returns<R.VersionText>(),
    description: 'The plain text of a version',
  }),
  restoreVersion: route({ method: 'POST', path: '/artifacts/:id/versions/:version/restore', params: 'version', returns: returns<R.Ok>() }),

  // Comments and inbox
  comments: route({ method: 'GET', path: '/objects/:id/comments', params: 'id', returns: returns<R.Comment[]>() }),
  addComment: route({ method: 'POST', path: '/objects/:id/comments', params: 'id', body: 'comment', status: 201, returns: returns<R.Created>() }),
  setResolved: route({ method: 'PUT', path: '/comments/:id/resolved', params: 'id', body: 'resolved', returns: returns<R.Ok>() }),
  inbox: route({ method: 'GET', path: '/inbox', returns: returns<R.Notification[]>() }),
  markRead: route({ method: 'POST', path: '/inbox/read', body: 'read', returns: returns<R.Ok>() }),
});

export type Routes = typeof routes;
export type RouteName = keyof Routes;

/**
 * Fills in a route's path parameters and query string, giving the path a client requests, such as
 * `/objects?workspaceId=…&limit=50`. Values are encoded; query values left undefined are left out.
 */
export function pathOf(route: Route, input: { params?: object; query?: object } = {}): string {
  const values = (input.params ?? {}) as Record<string, unknown>;
  const path = route.path.replace(/:([A-Za-z]+)/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined || value === null || value === '') throw new Error(`${route.name} needs the path parameter ${key}`);
    return encodeURIComponent(String(value));
  });
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query ?? {})) if (value !== undefined) query.append(key, String(value));
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

/** A value as JSON.stringify sends it: dates become strings. A server can return `T` where `Wire<T>` is the response. */
export type Wire<T> = T extends Date
  ? string
  : T extends readonly (infer U)[]
    ? Wire<U>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;
