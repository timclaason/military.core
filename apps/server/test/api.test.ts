import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { authConfigFromEnv } from '../src/config.ts';
import { type Db, connect, migrate } from '@military/core';

let db: Db;
let app: FastifyInstance;
let ws: string;
// Names are unique per run because TEST_DATABASE_URL may point at a database that is reused.
const run = randomUUID().slice(0, 8);
const [ADMIN, EDITOR, VIEWER, OUTSIDER] = ['admin', 'editor', 'viewer', 'outsider'].map((n) => `${n}-${run}`) as [
  string, string, string, string,
];

async function call(user: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const response = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { 'x-dev-user': user },
    ...(payload ? { payload } : {}),
  });
  return { status: response.statusCode, body: response.json() };
}

const U = { level: 'UNCLASSIFIED', caveats: [] };
const S = { level: 'SECRET', caveats: [] };
async function make(type: string, title: string, marking: object = U, data: object = {}, user = ADMIN) {
  const r = await call(user, 'POST', '/objects', { workspaceId: ws, type, title, data, marking });
  expect(r.body).toMatchObject({ title });
  return r.body as { id: string; revision: number };
}
const link = (user: string, from: string, kind: string, to: string) =>
  call(user, 'POST', '/relationships', { from, kind, to });

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  await migrate(db); // Running again must be harmless.
  app = await buildApp({ db, auth: { mode: 'dev' }, rateLimitPerMinute: 100_000 });
  for (const [subject, level, caveats, admin] of [
    [ADMIN, 'SECRET', ['NOFORN'], true],
    [EDITOR, 'CUI', [], false],
    [VIEWER, 'UNCLASSIFIED', [], false],
    [OUTSIDER, 'TOP SECRET', ['NOFORN'], true],
  ]) {
    await db.query(
      'insert into users (subject, display_name, level, caveats, is_system_admin) values ($1, $1, $2, $3, $4)',
      [subject, level, caveats, admin],
    );
  }
});
afterAll(async () => {
  await app.close();
  await db.close();
});
beforeEach(async () => {
  ws = (await call(ADMIN, 'POST', '/workspaces', { name: 'Test', kind: 'exercise' })).body.id;
  await call(ADMIN, 'PUT', `/workspaces/${ws}/members`, { subject: EDITOR, role: 'editor' });
  await call(ADMIN, 'PUT', `/workspaces/${ws}/members`, { subject: VIEWER, role: 'viewer' });
});

test('requests need a known user', async () => {
  expect((await call('nobody', 'GET', '/me')).status).toBe(401);
  expect((await app.inject('/api/v1/me')).statusCode).toBe(401);
});

test('development sign-in is refused in production', () => {
  expect(() => authConfigFromEnv({ AUTH_MODE: 'dev', NODE_ENV: 'production' })).toThrow();
  expect(() => authConfigFromEnv({})).toThrow();
});

test('membership is required, even for a system administrator with a higher clearance', async () => {
  const { id } = await make('objective', 'OAK');
  expect((await call(OUTSIDER, 'GET', `/objects/${id}`)).status).toBe(404);
  expect((await call(OUTSIDER, 'GET', `/objects?workspaceId=${ws}`)).body).toEqual([]);
  expect((await call(OUTSIDER, 'GET', `/workspaces/${ws}/members`)).status).toBe(404);
});

test('viewers cannot write', async () => {
  const { id } = await make('objective', 'OAK');
  expect((await call(VIEWER, 'PATCH', `/objects/${id}`, { expectedRevision: 1, title: 'X' })).status).toBe(403);
  expect((await call(VIEWER, 'DELETE', `/objects/${id}?expectedRevision=1`)).status).toBe(403);
  const create = { workspaceId: ws, type: 'task', title: 'X', marking: U };
  expect((await call(VIEWER, 'POST', '/objects', create)).status).toBe(403);
});

test('a marking hides an object from reads, lists, search and relationships', async () => {
  const secret = await make('unit', 'Hidden unit', S, { designation: 'zebra' });
  const task = await make('task', 'Visible task', U, { description: 'zebra crossing' });
  expect((await link(ADMIN, task.id, 'assigned_to', secret.id)).status).toBe(201);

  expect((await call(ADMIN, 'GET', `/objects?workspaceId=${ws}&q=zebra`)).body).toHaveLength(2);
  const found = (await call(EDITOR, 'GET', `/objects?workspaceId=${ws}&q=zebra`)).body;
  expect(found.map((o: { title: string }) => o.title)).toEqual(['Visible task']);
  expect((await call(EDITOR, 'GET', `/objects/${secret.id}`)).status).toBe(404);
  expect((await call(EDITOR, 'GET', `/objects/${task.id}/relationships`)).body).toEqual([]);
  expect((await link(EDITOR, task.id, 'assigned_to', secret.id)).status).toBe(404);
});

test('caveats restrict access separately from the level', async () => {
  const { id } = await make('task', 'Caveated', { level: 'UNCLASSIFIED', caveats: ['noforn'] });
  expect((await call(ADMIN, 'GET', `/objects/${id}`)).body.marking.caveats).toEqual(['NOFORN']);
  expect((await call(EDITOR, 'GET', `/objects/${id}`)).status).toBe(404);
});

test('users cannot apply a marking above their own access', async () => {
  const create = { workspaceId: ws, type: 'task', title: 'X', marking: S };
  expect((await call(EDITOR, 'POST', '/objects', create)).status).toBe(403);
});

test('lowering a marking needs an admin and a reason, and older revisions stay hidden', async () => {
  const { id } = await make('task', 'Sensitive title', { level: 'CUI', caveats: [] });
  const patch = { expectedRevision: 1, title: 'Clean title', marking: U };
  expect((await call(EDITOR, 'PATCH', `/objects/${id}`, { ...patch, note: 'why' })).status).toBe(403);
  expect((await call(ADMIN, 'PATCH', `/objects/${id}`, patch)).status).toBe(422);
  expect((await call(ADMIN, 'PATCH', `/objects/${id}`, { ...patch, note: 'Reviewed' })).status).toBe(200);

  const seen = (await call(VIEWER, 'GET', `/objects/${id}/revisions`)).body;
  expect(seen.map((r: { title: string }) => r.title)).toEqual(['Clean title']);
  expect((await call(ADMIN, 'GET', `/objects/${id}/revisions`)).body).toHaveLength(2);
});

test('restoring a revision brings its marking back with it', async () => {
  const { id } = await make('task', 'Sensitive title', S);
  await call(ADMIN, 'PATCH', `/objects/${id}`, { expectedRevision: 1, title: 'Clean', marking: U, note: 'Reviewed' });
  const restored = await call(ADMIN, 'POST', `/objects/${id}/restore`, { revision: 1, expectedRevision: 2 });
  expect(restored.body).toMatchObject({ title: 'Sensitive title', revision: 3, marking: S });
  expect((await call(VIEWER, 'GET', `/objects/${id}`)).status).toBe(404);
});

test('a stale edit is rejected and returns the current version', async () => {
  const { id } = await make('task', 'One');
  await call(EDITOR, 'PATCH', `/objects/${id}`, { expectedRevision: 1, title: 'Two' });
  const stale = await call(ADMIN, 'PATCH', `/objects/${id}`, { expectedRevision: 1, title: 'Three' });
  expect(stale.status).toBe(409);
  expect(stale.body.detail.current).toMatchObject({ title: 'Two', revision: 2 });
});

test('only one of several simultaneous edits wins', async () => {
  const { id } = await make('task', 'One');
  const edits = ['A', 'B', 'C', 'D'].map((title) => call(ADMIN, 'PATCH', `/objects/${id}`, { expectedRevision: 1, title }));
  const statuses = (await Promise.all(edits)).map((r) => r.status).sort();
  expect(statuses).toEqual([200, 409, 409, 409]);
});

test('field values are validated against the type', async () => {
  const bad = { workspaceId: ws, type: 'objective', title: 'X', marking: U, data: { location: 'nowhere', nope: 1 } };
  const r = await call(ADMIN, 'POST', '/objects', bad);
  expect(r.status).toBe(422);
  expect(r.body.detail.map((d: { field: string }) => d.field).sort()).toEqual(['location', 'nope']);
  expect((await call(ADMIN, 'POST', '/objects', { ...bad, type: 'no_such_type', data: {} })).status).toBe(422);
});

test('relationships follow the rules for their kind', async () => {
  const a = await make('task', 'A');
  const b = await make('task', 'B');
  const c = await make('task', 'C');
  expect((await link(EDITOR, a.id, 'assigned_to', b.id)).status).toBe(422);
  expect((await link(EDITOR, a.id, 'depends_on', a.id)).status).toBe(422);
  expect((await link(EDITOR, a.id, 'depends_on', b.id)).status).toBe(201);
  expect((await link(EDITOR, a.id, 'depends_on', b.id)).status).toBe(409);
  expect((await link(EDITOR, b.id, 'depends_on', c.id)).status).toBe(201);
  expect((await link(EDITOR, c.id, 'depends_on', a.id)).status).toBe(409);
  expect((await link(VIEWER, a.id, 'depends_on', c.id)).status).toBe(403);
});

test('a removed relationship can be added again', async () => {
  const a = await make('task', 'A');
  const b = await make('task', 'B');
  const { body } = await link(EDITOR, a.id, 'depends_on', b.id);
  expect((await call(VIEWER, 'DELETE', `/relationships/${body.id}`)).status).toBe(403);
  expect((await call(EDITOR, 'DELETE', `/relationships/${body.id}`)).status).toBe(200);
  expect((await call(EDITOR, 'GET', `/objects/${a.id}/relationships`)).body).toEqual([]);
  expect((await link(EDITOR, a.id, 'depends_on', b.id)).status).toBe(201);
});

test('impact follows relationships outward and stops at hidden objects', async () => {
  const mission = await make('mission', 'Mission', U, { statement: 'Do it' });
  const objective = await make('objective', 'Objective', S);
  const task = await make('task', 'Task');
  const later = await make('task', 'Later task');
  const unit = await make('unit', 'Unit');
  await link(ADMIN, objective.id, 'supports', mission.id);
  await link(ADMIN, task.id, 'supports', objective.id);
  await link(ADMIN, later.id, 'depends_on', task.id);
  await link(ADMIN, task.id, 'assigned_to', unit.id);

  const summary = async (user: string) =>
    (await call(user, 'GET', `/objects/${unit.id}/impact`)).body.affected.map(
      (a: { depth: number; object: { title: string } }) => `${a.depth} ${a.object.title}`,
    );
  expect((await summary(ADMIN)).sort()).toEqual(['1 Task', '2 Later task', '2 Objective', '3 Mission']);
  // The mission is visible to the viewer, but the only path to it is not.
  expect((await summary(VIEWER)).sort()).toEqual(['1 Task', '2 Later task']);
  expect((await call(ADMIN, 'GET', `/objects/${mission.id}/impact`)).body.affected).toEqual([]);
});

test('deleted objects disappear from every view', async () => {
  const a = await make('task', 'A');
  const b = await make('task', 'B');
  await link(EDITOR, a.id, 'depends_on', b.id);
  expect((await call(EDITOR, 'DELETE', `/objects/${b.id}?expectedRevision=1`)).status).toBe(200);
  expect((await call(EDITOR, 'GET', `/objects/${b.id}`)).status).toBe(404);
  expect((await call(EDITOR, 'GET', `/objects/${a.id}/relationships`)).body).toEqual([]);
});

test('admins define custom types that evolve without breaking stored data', async () => {
  const fields = [{ key: 'callsign', label: 'Callsign', kind: 'text', required: true }];
  const path = `/workspaces/${ws}/types/radio_net`;
  expect((await call(EDITOR, 'PUT', path, { label: 'Radio net', fields, expectedVersion: 0 })).status).toBe(403);
  expect((await call(ADMIN, 'PUT', path, { label: 'Radio net', fields, expectedVersion: 0 })).status).toBe(200);
  const net = await make('radio_net', 'Command net', U, { callsign: 'Anvil' }, EDITOR);

  expect((await call(ADMIN, 'PUT', path, { label: 'Radio net', fields: [], expectedVersion: 1 })).status).toBe(422);
  const next = [{ ...fields[0], retired: true }, { key: 'band', label: 'Band', kind: 'enum', options: ['HF', 'VHF'] }];
  expect((await call(ADMIN, 'PUT', path, { label: 'Radio net', fields: next, expectedVersion: 1 })).body.version).toBe(2);
  expect((await call(ADMIN, 'PUT', path, { label: 'Stale', fields: next, expectedVersion: 1 })).status).toBe(409);
  expect((await call(EDITOR, 'GET', `/objects/${net.id}`)).body.data).toEqual({ callsign: 'Anvil' });
  const takeover = await call(ADMIN, 'PUT', `/workspaces/${ws}/types/task`, { label: 'X', fields, expectedVersion: 0 });
  expect(takeover.status).toBe(409);
});

test('revoking access takes effect on the next request', async () => {
  const { id } = await make('task', 'A');
  expect((await call(VIEWER, 'GET', `/objects/${id}`)).status).toBe(200);
  await call(ADMIN, 'PUT', `/workspaces/${ws}/members`, { subject: VIEWER, role: null });
  expect((await call(VIEWER, 'GET', `/objects/${id}`)).status).toBe(404);
});

test('a workspace keeps at least one admin, and hidden parents are not disclosed', async () => {
  expect((await call(ADMIN, 'PUT', `/workspaces/${ws}/members`, { subject: ADMIN, role: 'viewer' })).status).toBe(422);
  const child = (await call(ADMIN, 'POST', '/workspaces', { name: 'Cell', kind: 'planning_team', parentId: ws })).body.id;
  await call(ADMIN, 'PUT', `/workspaces/${child}/members`, { subject: OUTSIDER, role: 'viewer' });
  const list = (await call(OUTSIDER, 'GET', '/workspaces')).body as { id: string; parentId: string | null }[];
  expect(list.find((w) => w.id === child)!.parentId).toBeNull();
  expect((await call(EDITOR, 'POST', '/workspaces', { name: 'X', kind: 'project' })).status).toBe(403);
});

test('actions are audited without content, and the log is tamper-evident', async () => {
  const { id } = await make('task', 'Distinctive title', S);
  const log = await call(ADMIN, 'GET', `/workspaces/${ws}/audit`);
  expect(log.body[0]).toMatchObject({ action: 'object.created', resourceId: id });
  expect(JSON.stringify(log.body)).not.toContain('Distinctive');
  expect((await call(EDITOR, 'GET', `/workspaces/${ws}/audit`)).status).toBe(403);
  const { rows } = await db.query<{ action: string }>('select action from audit_events order by id desc limit 1');
  expect(rows[0]!.action).toBe('access.denied');

  expect((await call(ADMIN, 'GET', '/audit/verify')).body.ok).toBe(true);
  await expect(db.query("update audit_events set action = 'x'")).rejects.toThrow(/append-only/);
  await expect(db.query('delete from audit_events')).rejects.toThrow(/append-only/);

  // Simulate someone with database ownership bypassing the trigger, then undo it.
  const tamper = (from: string, to: string) =>
    db.exec(`alter table audit_events disable trigger audit_append_only;
      update audit_events set action = '${to}' where resource_id = '${id}' and action = '${from}';
      alter table audit_events enable trigger audit_append_only;`);
  await tamper('object.created', 'forged');
  expect((await call(ADMIN, 'GET', '/audit/verify')).body.ok).toBe(false);
  await tamper('forged', 'object.created');
  expect((await call(ADMIN, 'GET', '/audit/verify')).body.ok).toBe(true);
});

test('malformed requests are rejected with details', async () => {
  expect((await call(ADMIN, 'GET', '/objects/not-a-uuid')).status).toBe(400);
  const r = await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type: 'task', title: ' ', marking: U });
  expect(r.status).toBe(400);
  expect(r.body.detail[0].field).toBe('title');
});

test('the OpenAPI document covers the API', async () => {
  const doc = (await app.inject('/openapi.json')).json();
  expect(doc.paths['/api/v1/objects'].post.requestBody.content['application/json'].schema.required).toContain('marking');
});

