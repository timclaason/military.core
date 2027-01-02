/**
 * Plans are shared: their items follow them, private means private, and sharing stays within the organisation and
 * never lifts a marking. See "Plans are shared" in docs/architecture.md.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type Db, connect, migrate } from '@military/core';

let db: Db;
let app: FastifyInstance;
const run = randomUUID().slice(0, 8);
const person = (n: string) => `share-${n}-${run}`;
// The owner administers the organisation; the others are in its workspaces, or in another organisation.
const [OWNER, MEMBER, VIEWER, LOW, GUEST, OUTSIDER] = ['owner', 'member', 'viewer', 'low', 'guest', 'outsider'].map(person) as [
  string, string, string, string, string, string,
];
const U = { level: 'UNCLASSIFIED', caveats: [] };
const S = { level: 'SECRET', caveats: [] };

async function call(user: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const response = await app.inject({ method, url: `/api/v1${url}`, headers: { 'x-dev-user': user }, ...(payload ? { payload } : {}) });
  return { status: response.statusCode, body: response.json() };
}

let org: string;
let ws: string;
let sibling: string;
let other: string;

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  app = await buildApp({ db, auth: { mode: 'dev' }, rateLimitPerMinute: 100_000 });
  for (const [subject, level] of [[OWNER, 'SECRET'], [MEMBER, 'SECRET'], [VIEWER, 'SECRET'], [LOW, 'UNCLASSIFIED'], [GUEST, 'SECRET'], [OUTSIDER, 'SECRET']]) {
    await db.query('insert into users (subject, display_name, level, is_system_admin) values ($1, $1, $2, $3)', [subject, level, subject === OWNER]);
  }
});
afterAll(async () => {
  await app.close();
  await db.close();
});
beforeEach(async () => {
  org = (await call(OWNER, 'POST', '/workspaces', { name: `Org ${run}`, kind: 'command' })).body.id;
  ws = (await call(OWNER, 'POST', '/workspaces', { name: 'Staff', kind: 'exercise', parentId: org })).body.id;
  sibling = (await call(OWNER, 'POST', '/workspaces', { name: 'Sibling', kind: 'exercise', parentId: org })).body.id;
  other = (await call(OWNER, 'POST', '/workspaces', { name: `Other ${run}`, kind: 'command' })).body.id;
  for (const [subject, role] of [[MEMBER, 'editor'], [VIEWER, 'viewer'], [LOW, 'editor']]) {
    await call(OWNER, 'PUT', `/workspaces/${ws}/members`, { subject, role });
  }
  await call(OWNER, 'PUT', `/workspaces/${sibling}/members`, { subject: GUEST, role: 'editor' });
  await call(OWNER, 'PUT', `/workspaces/${other}/members`, { subject: OUTSIDER, role: 'admin' });
});

const newPlan = async (extra: object = {}, by = OWNER) => {
  const r = await call(by, 'POST', '/objects', { workspaceId: ws, type: 'plan', title: 'OPLAN', data: { kind: 'Operation plan' }, marking: U, ...extra });
  expect(r.status).toBe(201);
  return r.body.id as string;
};
const inPlan = async (plan: string, title: string, marking = U, by = OWNER) => {
  const r = await call(by, 'POST', `/plans/${plan}/items/new`, { type: 'task', title, marking });
  expect(r.status).toBe(201);
  return r.body.object.id as string;
};
const share = (plan: string, grantee: object, role: string | null, by = OWNER) => call(by, 'PUT', `/plans/${plan}/sharing`, { ...grantee, role });
const sees = async (user: string, id: string) => (await call(user, 'GET', `/objects/${id}`)).status === 200;
const titles = async (user: string) => ((await call(user, 'GET', `/objects?workspaceId=${ws}`)).body as { title: string }[]).map((o) => o.title);

test('a new plan is private to its creator, with everything made in it', async () => {
  const plan = await newPlan();
  const task = await inPlan(plan, 'Private task');
  const loose = (await call(OWNER, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'Workspace task', marking: U })).body.id;
  expect((await call(OWNER, 'GET', `/objects/${task}`)).body).toMatchObject({ planId: plan });
  expect((await call(OWNER, 'GET', `/objects/${plan}`)).body).toMatchObject({ planId: plan });

  // Other members of the workspace, even its admins, see neither the plan nor its items, anywhere.
  for (const user of [MEMBER, VIEWER]) {
    expect(await sees(user, plan)).toBe(false);
    expect(await sees(user, task)).toBe(false);
    expect(await sees(user, loose)).toBe(true);
    expect(await titles(user)).toEqual(['Workspace task']);
    expect((await call(user, 'GET', `/plans?workspaceId=${ws}`)).body).toEqual([]);
    expect((await call(user, 'GET', `/plans/${plan}`)).status).toBe(404);
    expect((await call(user, 'GET', `/plans/${plan}/sharing`)).status).toBe(404);
  }
  expect((await call(MEMBER, 'GET', `/objects?workspaceId=${ws}&q=Private`)).body).toEqual([]);
  expect((await call(MEMBER, 'POST', `/plans/${plan}/items/new`, { type: 'task', title: 'X', marking: U })).status).toBe(404);

  const sharing = (await call(OWNER, 'GET', `/plans/${plan}/sharing`)).body;
  expect(sharing).toMatchObject({ role: 'admin', grants: [{ kind: 'user', name: OWNER, role: 'admin' }], people: [{ subject: OWNER, role: 'admin' }] });
});

test('each role does what it says: viewers read, editors change, managers share', async () => {
  const plan = await newPlan();
  const task = await inPlan(plan, 'Task');
  expect((await share(plan, { user: MEMBER }, 'viewer')).status).toBe(200);
  expect(await sees(MEMBER, task)).toBe(true);
  expect((await call(MEMBER, 'GET', `/objects/${task}/role`)).body).toEqual({ role: 'viewer' });
  expect((await call(MEMBER, 'PATCH', `/objects/${task}`, { expectedRevision: 1, title: 'Renamed' })).status).toBe(403);
  expect((await call(MEMBER, 'POST', `/plans/${plan}/items/new`, { type: 'task', title: 'X', marking: U })).status).toBe(403);

  await share(plan, { user: MEMBER }, 'editor');
  expect((await call(MEMBER, 'PATCH', `/objects/${task}`, { expectedRevision: 1, title: 'Renamed' })).status).toBe(200);
  expect((await call(MEMBER, 'POST', `/plans/${plan}/items/new`, { type: 'task', title: 'By member', marking: U })).status).toBe(201);
  expect((await call(MEMBER, 'POST', `/objects/${task}/comments`, { body: 'Looks right' })).status).toBe(201);
  // Editors do not change who the plan is shared with.
  expect((await share(plan, { user: VIEWER }, 'viewer', MEMBER)).status).toBe(403);
  expect((await call(MEMBER, 'GET', `/plans/${plan}/sharing/candidates?q=share`)).status).toBe(403);

  await share(plan, { user: MEMBER }, 'admin');
  expect((await share(plan, { user: VIEWER }, 'viewer', MEMBER)).status).toBe(200);
  // Stopping sharing takes access away at once.
  await share(plan, { user: VIEWER }, null, MEMBER);
  expect(await sees(VIEWER, task)).toBe(false);
  expect((await share(plan, { user: VIEWER }, null)).status).toBe(404);
});

test('shared with a workspace, members get at most their own workspace role', async () => {
  const plan = await newPlan({ sharing: 'workspace' });
  const task = await inPlan(plan, 'Task');
  expect((await call(VIEWER, 'GET', `/objects/${task}/role`)).body).toEqual({ role: 'viewer' });
  expect((await call(MEMBER, 'GET', `/objects/${task}/role`)).body).toEqual({ role: 'editor' });
  // Sharing it with the workspace as viewers limits everyone to reading.
  await share(plan, { workspace: ws }, 'viewer');
  expect((await call(MEMBER, 'GET', `/objects/${task}/role`)).body).toEqual({ role: 'viewer' });
  // Someone named on their own keeps that role, whatever the workspace gives.
  await share(plan, { user: VIEWER }, 'editor');
  expect((await call(VIEWER, 'GET', `/objects/${task}/role`)).body).toEqual({ role: 'editor' });
});

test('groups share with their members, and changes to a group change access', async () => {
  const plan = await newPlan();
  const task = await inPlan(plan, 'Task');
  const group = await call(OWNER, 'POST', '/groups', { orgId: org, name: 'Logistics cell' });
  expect(group.status).toBe(201);
  expect((await call(OWNER, 'POST', '/groups', { orgId: org, name: 'logistics CELL' })).status).toBe(409);
  // Groups belong to an organisation, and only its admins manage them.
  expect((await call(OWNER, 'POST', '/groups', { orgId: ws, name: 'Not top level' })).status).toBe(422);
  expect((await call(MEMBER, 'POST', '/groups', { orgId: org, name: 'Mine' })).status).toBe(403);
  expect((await call(MEMBER, 'PUT', `/groups/${group.body.id}/members`, { subject: MEMBER, member: true })).status).toBe(403);
  expect((await call(OWNER, 'PUT', `/groups/${group.body.id}/members`, { subject: OUTSIDER, member: true })).status).toBe(422);

  await call(OWNER, 'PUT', `/groups/${group.body.id}/members`, { subject: MEMBER, member: true });
  await share(plan, { group: group.body.id }, 'editor');
  expect(await sees(MEMBER, task)).toBe(true);
  expect((await call(MEMBER, 'GET', `/groups?orgId=${org}`)).body).toEqual([
    expect.objectContaining({ name: 'Logistics cell', members: [{ subject: MEMBER, displayName: MEMBER }], canManage: false }),
  ]);
  expect((await call(OUTSIDER, 'GET', `/groups?orgId=${org}`)).status).toBe(404);

  await call(OWNER, 'PUT', `/groups/${group.body.id}/members`, { subject: MEMBER, member: false });
  expect(await sees(MEMBER, task)).toBe(false);
  await call(OWNER, 'PUT', `/groups/${group.body.id}/members`, { subject: MEMBER, member: true });
  expect((await call(OWNER, 'DELETE', `/groups/${group.body.id}`)).status).toBe(200);
  expect(await sees(MEMBER, task)).toBe(false);
  expect((await call(OWNER, 'GET', `/plans/${plan}/sharing`)).body.grants).toHaveLength(1);
});

test('sharing stays in the organisation, and reaches people outside the plan\'s own workspace', async () => {
  const plan = await newPlan();
  const task = await inPlan(plan, 'Task');
  expect((await share(plan, { user: OUTSIDER }, 'viewer')).status).toBe(422);
  expect((await share(plan, { workspace: other }, 'viewer')).status).toBe(422);
  const foreign = (await call(OWNER, 'POST', '/groups', { orgId: other, name: 'Elsewhere' })).body.id;
  expect((await share(plan, { group: foreign }, 'viewer')).status).toBe(422);
  const candidates = (await call(OWNER, 'GET', `/plans/${plan}/sharing/candidates?q=share`)).body;
  expect(candidates.people.map((p: { subject: string }) => p.subject)).toContain(GUEST);
  expect(candidates.people.map((p: { subject: string }) => p.subject)).not.toContain(OUTSIDER);

  // Someone in a sibling workspace works on the plan without joining its workspace.
  expect((await call(GUEST, 'GET', '/workspaces')).body.map((w: { id: string }) => w.id)).not.toContain(ws);
  await share(plan, { user: GUEST }, 'editor');
  const listed = (await call(GUEST, 'GET', '/workspaces')).body.find((w: { id: string }) => w.id === ws);
  expect(listed).toMatchObject({ role: null });
  expect((await call(GUEST, 'GET', `/workspaces/${ws}/types`)).status).toBe(200);
  expect((await call(GUEST, 'GET', `/workspaces/${ws}/members`)).status).toBe(404);
  expect((await call(GUEST, 'GET', `/plans?workspaceId=${ws}`)).body.map((p: { plan: { id: string } }) => p.plan.id)).toEqual([plan]);
  expect((await call(GUEST, 'POST', `/plans/${plan}/items/new`, { type: 'spreadsheet', title: 'Guest sheet', marking: U })).status).toBe(201);
  // Only what is shared: the workspace's other items stay hidden.
  await call(OWNER, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'Workspace task', marking: U });
  expect((await titles(GUEST)).sort()).toEqual(['Guest sheet', 'OPLAN', 'Task']);
  expect((await call(GUEST, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'X', marking: U })).status).toBe(404);
  expect(await sees(GUEST, task)).toBe(true);
});

test('sharing never lifts a marking', async () => {
  const plan = await newPlan({ sharing: 'workspace' });
  await inPlan(plan, 'Open task');
  await inPlan(plan, 'Secret task', S);
  await share(plan, { user: LOW }, 'admin');
  expect((await call(LOW, 'GET', `/plans/${plan}`)).body.outputs.map((o: { object: { title: string } }) => o.object.title)).toEqual(['Open task']);
});

test('an item follows its own plan, wherever it is linked', async () => {
  const home = await newPlan();
  const task = await inPlan(home, 'Home task');
  const other = await newPlan({ sharing: 'workspace' });
  expect((await call(OWNER, 'POST', `/plans/${other}/items`, { objectId: task })).status).toBe(201);
  // Members can see the other plan, but not the item linked into it from a private one.
  expect((await call(MEMBER, 'GET', `/plans/${other}`)).body.outputs).toEqual([]);
  expect((await call(OWNER, 'GET', `/objects/${task}`)).body.planId).toBe(home);
});

test('a plan always keeps someone who can manage it', async () => {
  const plan = await newPlan();
  expect((await share(plan, { user: OWNER }, 'editor')).status).toBe(409);
  expect((await share(plan, { user: OWNER }, null)).status).toBe(409);

  // Through a workspace: removing the last member who could manage it is refused.
  const shared = await newPlan({ sharing: 'workspace' }, OWNER);
  await call(OWNER, 'PUT', `/workspaces/${ws}/members`, { subject: MEMBER, role: 'admin' });
  await share(shared, { user: OWNER }, null, MEMBER);
  await call(MEMBER, 'PUT', `/workspaces/${ws}/members`, { subject: OWNER, role: 'viewer' });
  expect((await call(OWNER, 'PUT', `/workspaces/${ws}/members`, { subject: MEMBER, role: 'editor' })).status).toBe(403);
  expect((await call(MEMBER, 'PUT', `/workspaces/${ws}/members`, { subject: MEMBER, role: null })).status).toBe(409);
  await call(MEMBER, 'PUT', `/workspaces/${ws}/members`, { subject: OWNER, role: 'admin' });

  // Through a group: deleting it, or removing its last manager, is refused.
  const group = (await call(OWNER, 'POST', '/groups', { orgId: org, name: 'Managers' })).body.id;
  await call(OWNER, 'PUT', `/groups/${group}/members`, { subject: MEMBER, member: true });
  const grouped = await newPlan();
  await share(grouped, { group }, 'admin');
  await share(grouped, { user: OWNER }, null, MEMBER);
  expect((await call(OWNER, 'PUT', `/groups/${group}/members`, { subject: MEMBER, member: false })).status).toBe(409);
  expect((await call(OWNER, 'DELETE', `/groups/${group}`)).status).toBe(409);
});

test('changes to sharing are audited', async () => {
  const plan = await newPlan();
  await share(plan, { user: MEMBER }, 'viewer');
  const { rows } = await db.query<{ action: string; detail: { from: string | null; to: string } }>(
    "select action, detail::jsonb as detail from audit_events where resource_id = $1 and action = 'plan.sharing_changed'",
    [plan],
  );
  expect(rows).toEqual([expect.objectContaining({ detail: expect.objectContaining({ from: null, to: 'viewer' }) })]);
});
