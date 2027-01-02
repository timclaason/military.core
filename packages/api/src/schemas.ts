/**
 * What the API accepts. The server validates every request with these schemas and builds its OpenAPI
 * document from them, so a client that uses them sends what the server will take.
 */
import { ARTIFACT_KINDS } from '@military/content/kinds';
import {
  CAVEAT_NAME,
  FIELD_KINDS,
  LEVEL_NAME,
  OPINIONS,
  PLAN_ROLES,
  STEP_ACTION_KINDS,
  STEP_STATUSES,
  WORKSPACE_ROLES,
} from '@military/domain';
import { z } from 'zod';
import { EXPORT_FORMATS } from './protocol.ts';

export const id = z.uuid();
export const name = z.string().trim().min(1).max(300);
export const key = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'Use lowercase letters, digits and underscores');
export const note = z.string().trim().min(1).max(2000);
const reason = z.string().trim().min(1).max(1000);
const limit = z.coerce.number().int().min(1).max(500).default(100);

export const marking = z.object({
  // Which levels exist depends on the server's vocabulary, so the server checks the name.
  level: z.string().trim().regex(LEVEL_NAME, 'Not a level name'),
  caveats: z
    .array(z.string().trim().toUpperCase().regex(CAVEAT_NAME))
    .max(20)
    .default([])
    .transform((c) => [...new Set(c)].sort()),
});
export const data = z.record(z.string(), z.unknown());

export const field = z
  .object({
    key: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,62}$/),
    label: name,
    kind: z.enum(FIELD_KINDS),
    required: z.boolean().optional(),
    options: z.array(name).min(1).max(200).optional(),
    retired: z.boolean().optional(),
  })
  .refine((f) => (f.kind === 'enum') === (f.options !== undefined), 'Options are needed for enum fields only');
export const fields = z
  .array(field)
  .max(100)
  .refine((all) => new Set(all.map((f) => f.key)).size === all.length, 'Field keys must be unique');

export const slotDef = z.object({
  key,
  label: name,
  type: key,
  many: z.boolean(),
  template: key.optional(),
  data: data.optional(),
  choose: key.optional(),
  approval: z.boolean().optional(),
  retired: z.boolean().optional(),
});
export const stepDef = z.object({
  key,
  label: name,
  purpose: z.string().trim().max(1000).default(''),
  outputs: z.array(slotDef).max(50).default([]),
  uses: z.array(key).max(100).default([]),
  actions: z
    .array(z.object({ key, label: name, kind: z.enum(STEP_ACTION_KINDS), matrix: key, options: key }))
    .max(10)
    .optional(),
  retired: z.boolean().optional(),
});

/** Path parameters. */
export const params = {
  id: z.object({ id }),
  caveat: z.object({ name: z.string().max(80) }),
  /** A type or process in a workspace. */
  keyed: z.object({ id, key }),
  planItem: z.object({ id, relationshipId: id }),
  planContent: z.object({ id, objectId: id }),
  step: z.object({ id, step: key }),
  action: z.object({ id, step: key, action: key }),
  version: z.object({ id, version: z.coerce.number().int().min(1).max(1_000_000_000) }),
};

/** Query strings. */
export const queries = {
  ticket: z.object({ ticket: z.string().max(100) }),
  people: z.object({ q: z.string().max(200).optional(), filter: z.enum(['all', 'waiting', 'disabled']).optional() }),
  directory: z.object({ q: z.string().max(200), includeDisabled: z.enum(['true', 'false']).optional() }),
  objects: z.object({
    workspaceId: id.optional(),
    type: key.optional(),
    q: z.string().trim().max(500).optional(),
    limit,
    offset: z.coerce.number().int().min(0).default(0),
  }),
  deleteObject: z.object({ expectedRevision: z.coerce.number().int() }),
  workspaceAudit: z.object({ before: z.coerce.number().int().optional(), limit }),
  audit: z.object({
    workspaceId: id.optional(),
    person: z.string().max(200).optional(),
    action: z.string().max(100).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    before: z.coerce.number().int().optional(),
    limit,
  }),
  plans: z.object({ workspaceId: id }),
  reviews: z.object({ objectId: id.optional() }),
  candidates: z.object({ q: z.string().trim().max(200).default('') }),
  groups: z.object({ orgId: id }),
  export: z.object({ format: z.enum(EXPORT_FORMATS) }),
};

/** Request bodies. */
export const bodies = {
  clearance: marking.extend({ reason }),
  roles: z.object({ isSystemAdmin: z.boolean(), isSecurityOfficer: z.boolean(), reason }),
  reasoned: z.object({ reason }),
  caveat: z.object({ name: z.string().max(80), description: z.string().max(500).default('') }),
  disabled: z.object({ disabled: z.boolean(), reason }),
  workspace: z.object({ name, kind: key, parentId: id.optional() }),
  member: z.object({ subject: name, role: z.enum(WORKSPACE_ROLES).nullable() }),
  settings: z.object({ allowSelfApproval: z.boolean() }),
  type: z.object({ label: name, fields, expectedVersion: z.number().int().min(0) }),
  process: z.object({
    label: name,
    description: z.string().trim().max(2000).default(''),
    steps: z.array(stepDef).min(1).max(30),
    expectedVersion: z.number().int().min(0),
  }),
  createObject: z.object({
    workspaceId: id,
    type: key,
    title: name,
    data: data.default({}),
    marking,
    process: key.optional(),
    /** For plans: only their creator (the default), or every member of the workspace at their own role. */
    sharing: z.enum(['private', 'workspace']).optional(),
  }),
  updateObject: z.object({
    expectedRevision: z.number().int(),
    title: name.optional(),
    data: data.optional(),
    marking: marking.optional(),
    note: note.optional(),
  }),
  restore: z.object({ revision: z.number().int(), expectedRevision: z.number().int() }),
  /** Without a slot, the item is in the plan without filling any step's output. */
  addItem: z.object({ slot: key.optional(), objectId: id }),
  /** Either a slot, whose recipe says what to make, or a type. */
  newItem: z
    .object({
      slot: key.optional(),
      type: key.optional(),
      title: name,
      marking,
      data: data.optional(),
      /** For documents, spreadsheets and other content: a template, or an item to copy. */
      template: key.optional(),
      copyFrom: id.optional(),
    })
    .refine((n) => (n.slot === undefined) !== (n.type === undefined), 'Give a slot or a type, not both')
    .refine((n) => !(n.slot && (n.template || n.copyFrom)), "A slot's recipe says how to start its item"),
  stepStatus: z.object({ status: z.enum(STEP_STATUSES) }),
  person: z.object({ subject: name, role: z.enum(PLAN_ROLES), assigned: z.boolean() }),
  submit: z.object({ objectId: id, note: note.optional() }),
  opinion: z.object({ opinion: z.enum(OPINIONS), comment: note.optional() }),
  decision: z.object({ decision: z.enum(['approve', 'send_back']), reason: note.optional() }),
  withdraw: z.object({ reason: note.optional() }),
  relationship: z.object({ kind: key, from: id, to: id }),
  artifact: z.object({
    workspaceId: id,
    type: z.enum(ARTIFACT_KINDS),
    title: name,
    marking,
    template: key.optional(),
    copyFrom: id.optional(),
  }),
  version: z.object({ note }),
  comment: z.object({
    body: z.string().trim().min(1).max(10_000),
    kind: z.enum(['comment', 'decision']).default('comment'),
    threadId: id.optional(),
    quote: z.string().max(500).optional(),
    anchor: z.string().max(100).optional(),
    mentions: z.array(id).max(50).default([]),
  }),
  resolved: z.object({ resolved: z.boolean() }),
  /** One of user (a person's ID), group or workspace. A null role stops sharing with them. */
  share: z
    .object({ user: name.optional(), group: id.optional(), workspace: id.optional(), role: z.enum(WORKSPACE_ROLES).nullable() })
    .refine((s) => [s.user, s.group, s.workspace].filter((x) => x !== undefined).length === 1, 'Give one of user, group or workspace'),
  group: z.object({ orgId: id, name }),
  groupMember: z.object({ subject: name, member: z.boolean() }),
  read: z.object({ ids: z.array(id).max(100) }),
};

/** What a client sends: fields with defaults may be left out. */
export type Body<K extends keyof typeof bodies> = z.input<(typeof bodies)[K]>;
export type Query<K extends keyof typeof queries> = z.input<(typeof queries)[K]>;
export type Params<K extends keyof typeof params> = z.input<(typeof params)[K]>;

/** What the server receives once a request is validated: defaults filled in, caveats sorted. */
export type ParsedBody<K extends keyof typeof bodies> = z.output<(typeof bodies)[K]>;
export type ParsedQuery<K extends keyof typeof queries> = z.output<(typeof queries)[K]>;
export type ParsedParams<K extends keyof typeof params> = z.output<(typeof params)[K]>;
