import { randomUUID } from 'node:crypto';
import { readCoa } from '@military/content';
import { strFromU8, unzipSync } from 'fflate';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { buildApp } from '../src/app.ts';
import { type Db, artifacts, connect, migrate } from '@military/core';

let db: Db;
let app: FastifyInstance;
let ws: string;
const run = randomUUID().slice(0, 8);
const [ADMIN, EDITOR, VIEWER] = ['admin', 'editor', 'viewer'].map((n) => `plan-${n}-${run}`) as [string, string, string];
const U = { level: 'UNCLASSIFIED', caveats: [] };
const S = { level: 'SECRET', caveats: [] };

async function call(user: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const response = await app.inject({ method, url: `/api/v1${url}`, headers: { 'x-dev-user': user }, ...(payload ? { payload } : {}) });
  return { status: response.statusCode, body: response.json() };
}

interface Plan {
  plan: { id: string; title: string };
  process: { key: string; version: number; workspaceId: string | null; steps: { key: string }[] };
  steps: { key: string; status: string }[];
  outputs: { slot: string | null; relationshipId: string; object: { id: string; type: string; title: string } }[];
  actions: { step: string; key: string; matrix: string | null; pending: number }[];
}
const getPlan = async (id: string, user = ADMIN) => (await call(user, 'GET', `/plans/${id}`)).body as Plan;
const slotted = async (id: string, slot: string | null, user = ADMIN) =>
  (await getPlan(id, user)).outputs.filter((o) => o.slot === slot).map((o) => o.object.title);

async function newPlan(extra: object = {}, workspaceId = ws) {
  const r = await call(ADMIN, 'POST', '/objects', {
    workspaceId,
    type: 'plan',
    title: 'OPLAN Test',
    data: { kind: 'Operation plan' },
    marking: U,
    // These tests are about plans, not sharing: everyone in the workspace sees them at their own role.
    sharing: 'workspace',
    ...extra,
  });
  expect(r.status).toBe(201);
  return r.body.id as string;
}
const createIn = (plan: string, slot: string, title: string, extra: object = {}, user = ADMIN) =>
  call(user, 'POST', `/plans/${plan}/items/new`, { slot, title, marking: U, ...extra });

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  app = await buildApp({ db, auth: { mode: 'dev' }, rateLimitPerMinute: 100_000 });
  for (const [subject, level] of [[ADMIN, 'SECRET'], [EDITOR, 'CUI'], [VIEWER, 'UNCLASSIFIED']]) {
    await db.query('insert into users (subject, display_name, level, is_system_admin) values ($1, $1, $2, $3)', [
      subject,
      level,
      subject === ADMIN,
    ]);
  }
});
afterAll(async () => {
  await app.close();
  await db.close();
});
beforeEach(async () => {
  ws = (await call(ADMIN, 'POST', '/workspaces', { name: 'Plans', kind: 'exercise' })).body.id;
  await call(ADMIN, 'PUT', `/workspaces/${ws}/members`, { subject: EDITOR, role: 'editor' });
  await call(ADMIN, 'PUT', `/workspaces/${ws}/members`, { subject: VIEWER, role: 'viewer' });
});

test('a new plan follows MDMP unless another process is chosen', async () => {
  const processes = (await call(VIEWER, 'GET', `/workspaces/${ws}/processes`)).body as { key: string }[];
  expect(processes.map((p) => p.key)).toEqual(['mdmp', 'basic']);

  const plan = await getPlan(await newPlan());
  expect(plan.process).toMatchObject({ key: 'mdmp', version: 1, workspaceId: null });
  expect(plan.steps.map((s) => s.key)).toEqual([
    'receipt', 'mission_analysis', 'coa_development', 'coa_analysis', 'coa_comparison', 'coa_approval', 'orders',
  ]);
  expect(plan.steps.every((s) => s.status === 'Not started')).toBe(true);
  expect(plan.outputs).toEqual([]);

  expect((await getPlan(await newPlan({ process: 'basic' }))).process.key).toBe('basic');
  expect((await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type: 'plan', title: 'X', data: { kind: 'Other' }, marking: U, process: 'nope' })).status).toBe(422);
  expect((await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'X', marking: U, process: 'mdmp' })).status).toBe(422);
  const task = (await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'Not a plan', marking: U })).body.id;
  expect((await call(ADMIN, 'GET', `/plans/${task}`)).status).toBe(404);
});

test('items are created from the slot recipe and linked to the plan', async () => {
  const plan = await newPlan();
  const warno = await createIn(plan, 'warno1', 'WARNO 1');
  expect(warno.status).toBe(201);
  expect(warno.body.object.type).toBe('document');
  const { rows } = await db.query<{ body: string }>('select body from objects where id = $1', [warno.body.object.id]);
  expect(rows[0]!.body).toMatch(/Warning order.*Situation/s);

  expect((await createIn(plan, 'courses_of_action', 'COA 1')).body.object.type).toBe('course_of_action');
  await createIn(plan, 'courses_of_action', 'COA 2');
  expect(await slotted(plan, 'courses_of_action')).toEqual(['COA 1', 'COA 2']);

  // One item per single slot.
  expect((await createIn(plan, 'warno1', 'Another')).status).toBe(409);
  // Required fields still apply, and nothing is left behind when they are missing.
  expect((await createIn(plan, 'mission', 'Mission')).status).toBe(422);
  expect((await createIn(plan, 'mission', 'Mission', { data: { statement: 'Seize the crossing.' } })).status).toBe(201);
  const before = (await call(ADMIN, 'GET', `/objects?workspaceId=${ws}&type=mission`)).body.length;
  expect(before).toBe(1);

  const links = (await call(ADMIN, 'GET', `/objects/${warno.body.object.id}/relationships`)).body as { kind: string; object: { id: string } }[];
  expect(links).toEqual([expect.objectContaining({ kind: 'in_plan', object: expect.objectContaining({ id: plan }) })]);
  expect((await call(ADMIN, 'GET', `/objects/${warno.body.object.id}/impact`)).body.affected.map((a: { object: { id: string } }) => a.object.id)).toContain(plan);
});

test('slots hold their own type, from the same workspace, and plan links are changed only through the plan', async () => {
  const plan = await newPlan();
  const task = (await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'Secure bridge', marking: U })).body.id;
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'risks', objectId: task })).status).toBe(422);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'nope', objectId: task })).status).toBe(422);
  const added = await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'tasks', objectId: task });
  expect(added.status).toBe(201);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'tasks', objectId: task })).status).toBe(409);

  const other = (await call(ADMIN, 'POST', '/workspaces', { name: 'Other', kind: 'exercise' })).body.id;
  const far = (await call(ADMIN, 'POST', '/objects', { workspaceId: other, type: 'task', title: 'Far', marking: U })).body.id;
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'tasks', objectId: far })).status).toBe(422);

  expect((await call(ADMIN, 'POST', '/relationships', { kind: 'in_plan', from: far, to: plan })).status).toBe(422);
  expect((await call(ADMIN, 'DELETE', `/relationships/${added.body.relationshipId}`)).status).toBe(422);

  expect((await call(ADMIN, 'DELETE', `/plans/${plan}/items/${added.body.relationshipId}`)).status).toBe(200);
  expect(await slotted(plan, 'tasks')).toEqual([]);
  // Taking it out of a slot leaves it in the plan; taking it out of the plan does not delete it.
  expect(await slotted(plan, null)).toEqual(['Secure bridge']);
  expect((await call(ADMIN, 'DELETE', `/plans/${plan}/contents/${task}`)).status).toBe(200);
  expect((await getPlan(plan)).outputs).toEqual([]);
  expect((await call(ADMIN, 'GET', `/objects/${task}`)).status).toBe(200);
});

test('the selected course of action is chosen from the plan, and leaves with it', async () => {
  const plan = await newPlan();
  const coa1 = (await createIn(plan, 'courses_of_action', 'COA 1')).body;
  const loose = (await call(ADMIN, 'POST', '/artifacts', { workspaceId: ws, type: 'course_of_action', title: 'Loose', marking: U })).body.id;
  expect((await createIn(plan, 'selected_coa', 'New')).status).toBe(422);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'selected_coa', objectId: loose })).status).toBe(422);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'selected_coa', objectId: coa1.object.id })).status).toBe(201);
  expect(await slotted(plan, 'selected_coa')).toEqual(['COA 1']);

  // It leaves the selection with its slot, and stays in the plan.
  await call(ADMIN, 'DELETE', `/plans/${plan}/items/${coa1.relationshipId}`);
  expect((await getPlan(plan)).outputs.map((o) => [o.slot, o.object.title])).toEqual([[null, 'COA 1']]);
});

test('a plan holds any item, in a slot or not, and each item once', async () => {
  const plan = await newPlan();
  const sheet = await call(ADMIN, 'POST', `/plans/${plan}/items/new`, { type: 'spreadsheet', title: 'Fuel', marking: U });
  expect(sheet.status).toBe(201);
  expect(sheet.body).toMatchObject({ slot: null, object: { type: 'spreadsheet', title: 'Fuel' } });
  const doc = await call(ADMIN, 'POST', `/plans/${plan}/items/new`, { type: 'document', title: 'Notes', template: 'opord', marking: U });
  expect(doc.status).toBe(201);
  const copy = await call(ADMIN, 'POST', `/plans/${plan}/items/new`, { type: 'spreadsheet', title: 'Fuel 2', copyFrom: sheet.body.object.id, marking: U });
  expect(copy.status).toBe(201);
  const unit = await call(ADMIN, 'POST', `/plans/${plan}/items/new`, { type: 'unit', title: '1-5 CAV', marking: U, data: { echelon: 'Battalion' } });
  expect(unit.status).toBe(201);
  // A slot or a type, not both, and never a plan in a plan.
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items/new`, { title: 'X', marking: U })).status).toBe(400);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items/new`, { slot: 'tasks', type: 'task', title: 'X', marking: U })).status).toBe(400);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items/new`, { type: 'plan', title: 'X', marking: U })).status).toBe(422);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { objectId: await newPlan() })).status).toBe(422);

  // An existing item joins the plan once; giving it a slot later moves it into the slot.
  const task = (await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'Screen', marking: U })).body.id;
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { objectId: task })).status).toBe(201);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { objectId: task })).status).toBe(409);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'tasks', objectId: task })).status).toBe(201);
  const outputs = (await getPlan(plan)).outputs;
  expect(outputs.map((o) => [o.slot, o.object.title])).toEqual([
    [null, 'Fuel'], [null, 'Notes'], [null, 'Fuel 2'], [null, '1-5 CAV'], ['tasks', 'Screen'],
  ]);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/items`, { objectId: task })).status).toBe(409);

  // Only editors add, and readers see only what they may.
  expect((await call(VIEWER, 'POST', `/plans/${plan}/items/new`, { type: 'task', title: 'V', marking: U })).status).toBe(403);
  expect((await call(VIEWER, 'DELETE', `/plans/${plan}/contents/${task}`)).status).toBe(403);
  await call(ADMIN, 'POST', `/plans/${plan}/items/new`, { type: 'task', title: 'Secret task', marking: S });
  expect((await getPlan(plan, VIEWER)).outputs.map((o) => o.object.title)).not.toContain('Secret task');
  expect((await call(ADMIN, 'DELETE', `/plans/${plan}/contents/${randomUUID()}`)).status).toBe(404);
});

test('readers see only the plan items they may see, and only editors change a plan', async () => {
  const plan = await newPlan();
  await createIn(plan, 'tasks', 'Open task');
  await createIn(plan, 'tasks', 'Secret task', { marking: S });
  expect(await slotted(plan, 'tasks')).toEqual(['Open task', 'Secret task']);
  expect(await slotted(plan, 'tasks', VIEWER)).toEqual(['Open task']);

  // A hidden item in a single slot is not disclosed by refusing another one.
  await createIn(plan, 'evaluation_criteria', 'Secret criteria', { marking: S });
  expect((await createIn(plan, 'evaluation_criteria', 'Criteria', {}, EDITOR)).status).toBe(201);
  expect(await slotted(plan, 'evaluation_criteria', EDITOR)).toEqual(['Criteria']);

  expect((await createIn(plan, 'tasks', 'Viewer task', {}, VIEWER)).status).toBe(403);
  expect((await call(VIEWER, 'PUT', `/plans/${plan}/steps/receipt`, { status: 'Done' })).status).toBe(403);
  const hidden = await newPlan({ marking: S });
  expect((await call(VIEWER, 'GET', `/plans/${hidden}`)).status).toBe(404);
});

test('the plan list shows each step and only the plans a reader may see', async () => {
  const open = await newPlan({ title: 'A open' });
  await newPlan({ title: 'B secret', marking: S });
  await call(ADMIN, 'PUT', `/plans/${open}/steps/receipt`, { status: 'Done' });
  const list = (await call(VIEWER, 'GET', `/plans?workspaceId=${ws}`)).body as { plan: { title: string }; process: { key: string }; steps: { key: string; label: string; status: string }[] }[];
  expect(list.map((p) => p.plan.title)).toEqual(['A open']);
  expect(list[0]!.process.key).toBe('mdmp');
  expect(list[0]!.steps[0]).toEqual({ key: 'receipt', label: 'Receipt of mission', status: 'Done' });
  expect((await call(ADMIN, 'GET', `/plans?workspaceId=${ws}`)).body).toHaveLength(2);
  const other = (await call(ADMIN, 'POST', '/workspaces', { name: 'Other', kind: 'exercise' })).body.id;
  expect((await call(VIEWER, 'GET', `/plans?workspaceId=${other}`)).status).toBe(404);
});

test('people set step status themselves, in any order', async () => {
  const plan = await newPlan();
  expect((await call(EDITOR, 'PUT', `/plans/${plan}/steps/coa_development`, { status: 'In progress' })).status).toBe(200);
  expect((await call(EDITOR, 'PUT', `/plans/${plan}/steps/receipt`, { status: 'Done' })).status).toBe(200);
  expect((await call(EDITOR, 'PUT', `/plans/${plan}/steps/nope`, { status: 'Done' })).status).toBe(422);
  expect((await call(EDITOR, 'PUT', `/plans/${plan}/steps/receipt`, { status: 'Finished' })).status).toBe(400);
  const steps = Object.fromEntries((await getPlan(plan)).steps.map((s) => [s.key, s.status]));
  expect(steps).toMatchObject({ receipt: 'Done', mission_analysis: 'Not started', coa_development: 'In progress' });
  const events = (await call(ADMIN, 'GET', `/workspaces/${ws}/audit`)).body as { action: string }[];
  expect(events.filter((e) => e.action === 'plan.step_status')).toHaveLength(2);
});

test('a process defined higher up is available below, evolves compatibly, and plans keep the version they started with', async () => {
  const org = (await call(ADMIN, 'POST', '/workspaces', { name: 'Org', kind: 'organization' })).body.id;
  const team = (await call(ADMIN, 'POST', '/workspaces', { name: 'Team', kind: 'planning_team', parentId: org })).body.id;
  const quick = {
    label: 'Quick',
    expectedVersion: 0,
    steps: [
      { key: 'think', label: 'Think', outputs: [{ key: 'ideas', label: 'Ideas', type: 'course_of_action', many: true }] },
      { key: 'pick', label: 'Pick', uses: ['ideas'], outputs: [{ key: 'pick', label: 'Pick', type: 'course_of_action', many: false, choose: 'ideas' }] },
    ],
  };
  expect((await call(ADMIN, 'PUT', `/workspaces/${org}/processes/quick`, quick)).status).toBe(200);
  expect((await call(ADMIN, 'GET', `/workspaces/${team}/processes`)).body.map((p: { key: string }) => p.key)).toContain('quick');
  const plan = await newPlan({ process: 'quick' }, team);
  expect((await getPlan(plan)).process).toMatchObject({ key: 'quick', version: 1, workspaceId: org });

  const dropped = { ...quick, expectedVersion: 1, steps: [quick.steps[0]] };
  expect((await call(ADMIN, 'PUT', `/workspaces/${org}/processes/quick`, dropped)).status).toBe(422);
  const retyped = { ...quick, expectedVersion: 1, steps: [{ ...quick.steps[0], outputs: [{ key: 'ideas', label: 'Ideas', type: 'task', many: true }] }, quick.steps[1]] };
  expect((await call(ADMIN, 'PUT', `/workspaces/${org}/processes/quick`, retyped)).status).toBe(422);
  const grown = { ...quick, expectedVersion: 1, steps: [...quick.steps, { key: 'tell', label: 'Tell', outputs: [{ key: 'order', label: 'Order', type: 'document', many: false, template: 'opord' }] }] };
  expect((await call(ADMIN, 'PUT', `/workspaces/${org}/processes/quick`, grown)).body.version).toBe(2);
  expect((await call(ADMIN, 'PUT', `/workspaces/${org}/processes/quick`, grown)).status).toBe(409);
  expect((await getPlan(plan)).process.version).toBe(1);

  expect((await call(ADMIN, 'PUT', `/workspaces/${org}/processes/mdmp`, quick)).status).toBe(409);
  const broken = { ...quick, steps: [{ key: 'a', label: 'A', uses: ['missing'], outputs: [{ key: 'x', label: 'X', type: 'nope', many: false }] }] };
  const refused = await call(ADMIN, 'PUT', `/workspaces/${org}/processes/broken`, broken);
  expect(refused.status).toBe(422);
  expect(refused.body.detail).toEqual([
    'Step "a" uses "missing", which no earlier step produces',
    'Slot "x" holds unknown type "nope"',
  ]);
  await call(ADMIN, 'PUT', `/workspaces/${org}/members`, { subject: EDITOR, role: 'editor' });
  expect((await call(EDITOR, 'PUT', `/workspaces/${org}/processes/other`, quick)).status).toBe(403);
});

const docxText = async (id: string, user = ADMIN) => {
  const response = await app.inject({ url: `/api/v1/artifacts/${id}/export?format=docx`, headers: { 'x-dev-user': user } });
  expect(response.statusCode).toBe(200);
  const xml = strFromU8(unzipSync(new Uint8Array(response.rawPayload))['word/document.xml']!);
  return xml.replace(/<w:p[ >]/g, '\n$&').replace(/<[^>]+>/g, '');
};

test("an order created in a plan lists the plan's items and follows the selected course of action", async () => {
  const plan = await newPlan();
  await createIn(plan, 'tasks', 'Plan task');
  await createIn(plan, 'tasks', 'Secret plan task', { marking: S });
  await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'Workspace task', marking: U });
  await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type: 'unit', title: 'Workspace unit', marking: U });
  const order = (await createIn(plan, 'order', 'OPORD 1')).body.object.id as string;

  let text = await docxText(order);
  expect(text).toContain('Plan task');
  expect(text).not.toContain('Workspace task');
  // Units have no slot in MDMP, so the task organization still comes from the workspace.
  expect(text).toContain('Workspace unit');
  expect(text).toContain('[No selected course of action yet]');
  expect(await docxText(order, EDITOR)).not.toContain('Secret plan task');

  const coa = (await createIn(plan, 'courses_of_action', 'COA 1')).body;
  await call(ADMIN, 'PATCH', `/objects/${coa.object.id}`, { expectedRevision: 1, data: { concept: 'Envelop from the north.' } });
  await call(ADMIN, 'POST', `/plans/${plan}/items`, { slot: 'selected_coa', objectId: coa.object.id });
  text = await docxText(order);
  expect(text).toContain('Envelop from the north.');

  // The same template outside a plan lists the workspace and has no slot values.
  const loose = (await call(ADMIN, 'POST', '/artifacts', { workspaceId: ws, type: 'document', title: 'Loose order', marking: U, template: 'opord' })).body.id;
  text = await docxText(loose);
  expect(text).toContain('Workspace task');
  expect(text).not.toContain('selected course of action');
});

test("a course of action created in a plan takes the plan's H-hour", async () => {
  const plan = await newPlan({ data: { kind: 'Operation plan', hHour: '2027-03-12T02:00:00Z' } });
  const coa = (await createIn(plan, 'courses_of_action', 'COA 1')).body.object.id as string;
  const doc = new Y.Doc();
  for (const update of await artifacts.loadContent(db, coa)) Y.applyUpdate(doc, update);
  expect(readCoa(doc).hHour).toBe('2027-03-12T02:00:00Z');
  const bare = await newPlan();
  const other = (await createIn(bare, 'courses_of_action', 'COA 2')).body.object.id as string;
  const doc2 = new Y.Doc();
  for (const update of await artifacts.loadContent(db, other)) Y.applyUpdate(doc2, update);
  expect(readCoa(doc2).hHour).toBeUndefined();
});

test("comparing adds the plan's courses of action to the evaluation criteria once", async () => {
  const plan = await newPlan();
  const pending = async () => (await getPlan(plan)).actions;
  const compare = (user = ADMIN) => call(user, 'POST', `/plans/${plan}/steps/coa_comparison/actions/compare`);
  await createIn(plan, 'courses_of_action', 'COA 1');
  expect(await pending()).toEqual([{ step: 'coa_comparison', key: 'compare', matrix: null, pending: 1 }]);
  expect((await compare()).status).toBe(422);

  const matrix = (await createIn(plan, 'evaluation_criteria', 'Criteria')).body.object.id as string;
  await createIn(plan, 'courses_of_action', 'COA 2');
  expect((await pending())[0]).toMatchObject({ matrix, pending: 2 });
  expect((await compare(VIEWER)).status).toBe(403);
  expect((await compare()).body).toEqual({ matrix, added: 2 });
  expect((await pending())[0]!.pending).toBe(0);
  expect((await compare()).body.added).toBe(0);
  expect((await call(ADMIN, 'POST', `/plans/${plan}/steps/coa_comparison/actions/nope`)).status).toBe(404);

  const text = await docxText(matrix);
  expect(text).toContain('COA 1');
  expect(text).toContain('COA 2');
  const links = (await call(ADMIN, 'GET', `/objects/${matrix}/relationships`)).body as { kind: string; object: { title: string } }[];
  expect(links.filter((l) => l.kind === 'references').map((l) => l.object.title).sort()).toEqual(['COA 1', 'COA 2']);
});
