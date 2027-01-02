import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type Db, connect, migrate } from '@military/core';

let db: Db;
let app: FastifyInstance;
let ws: string;
const run = randomUUID().slice(0, 8);
const [OWNER, APPROVER, REVIEWER, EDITOR, LOW, OUTSIDER] = ['owner', 'approver', 'reviewer', 'editor', 'low', 'outsider'].map(
  (n) => `review-${n}-${run}`,
) as [string, string, string, string, string, string];
const U = { level: 'UNCLASSIFIED', caveats: [] };
const S = { level: 'SECRET', caveats: [] };

async function call(user: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const response = await app.inject({ method, url: `/api/v1${url}`, headers: { 'x-dev-user': user }, ...(payload ? { payload } : {}) });
  return { status: response.statusCode, body: response.json() };
}

interface Review {
  id: string;
  objectId: string;
  state: string;
  revision: number;
  contentVersion: number | null;
  reason: string | null;
  opinions: { name: string; opinion: string; comment: string | null }[];
  changed: boolean;
  approver: { name: string };
}

const newPlan = async () => (await call(OWNER, 'POST', '/objects', { workspaceId: ws, type: 'plan', title: 'OPLAN', data: { kind: 'Operation plan' }, marking: U, sharing: 'workspace' })).body.id as string;
const name = (plan: string, subject: string, role: string, assigned = true, by = OWNER) =>
  call(by, 'PUT', `/plans/${plan}/people`, { subject, role, assigned });
const createIn = async (plan: string, slot: string, title: string, extra: object = {}) =>
  (await call(OWNER, 'POST', `/plans/${plan}/items/new`, { slot, title, marking: U, ...extra })).body.object as { id: string; revision: number };
const submit = (plan: string, objectId: string, by = OWNER) => call(by, 'POST', `/plans/${plan}/reviews`, { objectId });
const decide = (review: string, decision: string, reason?: string, by = APPROVER) =>
  call(by, 'POST', `/reviews/${review}/decision`, { decision, ...(reason && { reason }) });
const reviewsOf = async (plan: string, user = OWNER) => (await call(user, 'GET', `/plans/${plan}/reviews`)).body as Review[];

/** A plan with an approver and a reviewer named. */
async function staffedPlan() {
  const plan = await newPlan();
  expect((await name(plan, APPROVER, 'approver')).status).toBe(200);
  expect((await name(plan, REVIEWER, 'reviewer')).status).toBe(200);
  return plan;
}

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  app = await buildApp({ db, auth: { mode: 'dev' }, rateLimitPerMinute: 100_000 });
  for (const [subject, level, admin] of [
    [OWNER, 'SECRET', true], [APPROVER, 'SECRET', false], [REVIEWER, 'CUI', false], [EDITOR, 'CUI', false], [LOW, 'UNCLASSIFIED', false], [OUTSIDER, 'SECRET', false],
  ] as const) {
    await db.query('insert into users (subject, display_name, level, is_system_admin) values ($1, $1, $2, $3)', [subject, level, admin]);
  }
  // The owner can see items the approver cannot.
  await db.query(`update users set caveats = '{NOFORN}' where subject = $1`, [OWNER]);
});
afterAll(async () => {
  await app.close();
  await db.close();
});
beforeEach(async () => {
  ws = (await call(OWNER, 'POST', '/workspaces', { name: 'Reviews', kind: 'exercise' })).body.id;
  // A commander who reads but does not edit can still approve.
  for (const [subject, role] of [[APPROVER, 'viewer'], [REVIEWER, 'editor'], [EDITOR, 'editor'], [LOW, 'viewer']]) {
    await call(OWNER, 'PUT', `/workspaces/${ws}/members`, { subject, role });
  }
});

test("a plan's creator owns it, and owners name its approver and reviewers", async () => {
  const plan = await newPlan();
  const people = async () => ((await call(LOW, 'GET', `/plans/${plan}/people`)).body as { subject: string; role: string }[]).map((p) => `${p.role}:${p.subject}`);
  expect(await people()).toEqual([`owner:${OWNER}`]);

  await name(plan, APPROVER, 'approver');
  await name(plan, EDITOR, 'approver');
  await name(plan, REVIEWER, 'reviewer');
  // One approver: naming another replaces the first.
  expect(await people()).toEqual([`owner:${OWNER}`, `approver:${EDITOR}`, `reviewer:${REVIEWER}`]);

  expect((await name(plan, LOW, 'reviewer', true, EDITOR)).status).toBe(403);
  expect((await name(plan, OUTSIDER, 'reviewer')).status).toBe(422);
  expect((await name(plan, OWNER, 'owner', false)).status).toBe(422);
  await name(plan, EDITOR, 'owner');
  expect((await name(plan, LOW, 'reviewer', true, EDITOR)).status).toBe(200);
  expect((await call(OUTSIDER, 'GET', `/plans/${plan}/people`)).status).toBe(404);
});

test('only owners submit, only items in the plan, and only to an approver cleared to see them', async () => {
  const plan = await newPlan();
  const order = await createIn(plan, 'order', 'OPORD');
  expect((await submit(plan, order.id)).status).toBe(422);
  await name(plan, LOW, 'approver');
  const secret = await createIn(plan, 'tasks', 'Secret task', { marking: S });
  expect((await submit(plan, secret.id)).body.error).toBe('The approver is not cleared to see this item');

  await name(plan, APPROVER, 'approver');
  expect((await submit(plan, order.id, EDITOR)).status).toBe(403);
  const loose = (await call(OWNER, 'POST', '/objects', { workspaceId: ws, type: 'task', title: 'Not in the plan', marking: U })).body.id;
  expect((await submit(plan, loose)).status).toBe(422);
  expect((await submit(plan, order.id)).status).toBe(201);
  expect((await submit(plan, order.id)).status).toBe(409);
  // The plan itself can be submitted.
  expect((await submit(plan, plan)).status).toBe(201);
});

test('a review records concurrence, a reasoned send-back, and an approval of exactly what was submitted', async () => {
  const plan = await staffedPlan();
  const order = await createIn(plan, 'order', 'OPORD');
  const first = (await submit(plan, order.id)).body as Review;
  expect(first).toMatchObject({ state: 'in_review', revision: 1, changed: false, approver: { name: APPROVER } });
  expect(first.contentVersion).toBeGreaterThan(0);
  const versions = (await call(OWNER, 'GET', `/artifacts/${order.id}/versions`)).body as { version: number; note: string }[];
  expect(versions.find((v) => v.version === first.contentVersion)?.note).toBe('Submitted for approval');

  expect((await call(EDITOR, 'PUT', `/reviews/${first.id}/opinion`, { opinion: 'concur' })).status).toBe(403);
  expect((await call(REVIEWER, 'PUT', `/reviews/${first.id}/opinion`, { opinion: 'non_concur', comment: 'Fires annex missing' })).status).toBe(200);
  expect((await call(OWNER, 'PUT', `/reviews/${first.id}/opinion`, { opinion: 'concur' })).status).toBe(403);
  expect((await decide(first.id, 'approve', undefined, OWNER)).status).toBe(403);
  expect((await decide(first.id, 'send_back')).status).toBe(422);
  const back = (await decide(first.id, 'send_back', 'Add the fires annex')).body as Review;
  expect(back).toMatchObject({ state: 'changes_requested', reason: 'Add the fires annex' });
  expect(back.opinions).toEqual([expect.objectContaining({ name: REVIEWER, opinion: 'non_concur', comment: 'Fires annex missing' })]);
  expect((await decide(first.id, 'approve')).status).toBe(409);

  const second = (await submit(plan, order.id)).body as Review;
  await call(REVIEWER, 'PUT', `/reviews/${second.id}/opinion`, { opinion: 'concur' });
  expect((await decide(second.id, 'approve', 'Approved as written')).body.state).toBe('approved');
  const third = (await submit(plan, order.id)).body as Review;
  await decide(third.id, 'approve');
  expect((await reviewsOf(plan)).map((r) => r.state)).toEqual(['approved', 'superseded', 'changes_requested']);

  const comments = (await call(OWNER, 'GET', `/objects/${order.id}/comments`)).body as { kind: string; body: string; author: string }[];
  expect(comments.filter((c) => c.kind === 'decision').map((c) => c.body)).toEqual([
    `Sent back for changes (revision 1, content version ${first.contentVersion}): Add the fires annex`,
    `Approved (revision 1, content version ${second.contentVersion}). Approved as written`,
    `Approved (revision 1, content version ${third.contentVersion}).`,
  ]);
  const actions = ((await call(OWNER, 'GET', `/workspaces/${ws}/audit`)).body as { action: string }[]).map((e) => e.action).filter((a) => a.startsWith('review.'));
  expect(actions.sort()).toEqual(['review.approved', 'review.approved', 'review.opinion', 'review.opinion', 'review.sent_back', 'review.submitted', 'review.submitted', 'review.submitted']);
});

test('changes after submission are flagged, and approving still covers only what was submitted', async () => {
  const plan = await staffedPlan();
  const task = await createIn(plan, 'tasks', 'Clear the east bank');
  const review = (await submit(plan, task.id)).body as Review;
  await call(OWNER, 'PATCH', `/objects/${task.id}`, { expectedRevision: task.revision, data: { purpose: 'Changed after submission' } });
  expect((await reviewsOf(plan))[0]).toMatchObject({ revision: 1, changed: true });
  expect(((await decide(review.id, 'approve')).body as Review)).toMatchObject({ state: 'approved', revision: 1, changed: true });

  // Live content: adding the courses of action to a submitted matrix changes it.
  const matrix = await createIn(plan, 'evaluation_criteria', 'Criteria');
  await createIn(plan, 'courses_of_action', 'COA 1');
  const pending = (await submit(plan, matrix.id)).body as Review;
  expect(pending.changed).toBe(false);
  await call(OWNER, 'POST', `/plans/${plan}/steps/coa_comparison/actions/compare`);
  expect((await reviewsOf(plan)).find((r) => r.id === pending.id)?.changed).toBe(true);
});

test("no one approves their own submission unless the workspace allows it", async () => {
  const plan = await newPlan();
  await name(plan, OWNER, 'approver');
  const task = await createIn(plan, 'tasks', 'Task');
  const review = (await submit(plan, task.id)).body as Review;
  expect((await decide(review.id, 'approve', undefined, OWNER)).status).toBe(403);
  expect((await call(EDITOR, 'PUT', `/workspaces/${ws}/settings`, { allowSelfApproval: true })).status).toBe(403);
  expect((await call(OWNER, 'PUT', `/workspaces/${ws}/settings`, { allowSelfApproval: true })).status).toBe(200);
  expect((await decide(review.id, 'approve', undefined, OWNER)).body.state).toBe('approved');
  const listed = (await call(OWNER, 'GET', '/workspaces')).body as { id: string; allowSelfApproval: boolean }[];
  expect(listed.find((w) => w.id === ws)?.allowSelfApproval).toBe(true);
});

test('owners withdraw submissions; approvers withdraw approvals with a reason', async () => {
  const plan = await staffedPlan();
  const task = await createIn(plan, 'tasks', 'Task');
  const first = (await submit(plan, task.id)).body as Review;
  expect((await call(EDITOR, 'POST', `/reviews/${first.id}/withdraw`, {})).status).toBe(403);
  expect((await call(OWNER, 'POST', `/reviews/${first.id}/withdraw`, {})).body.state).toBe('withdrawn');
  expect((await call(OWNER, 'POST', `/reviews/${first.id}/withdraw`, {})).status).toBe(409);

  const second = (await submit(plan, task.id)).body as Review;
  await decide(second.id, 'approve');
  expect((await call(OWNER, 'POST', `/reviews/${second.id}/withdraw`, { reason: 'No' })).status).toBe(403);
  expect((await call(APPROVER, 'POST', `/reviews/${second.id}/withdraw`, {})).status).toBe(422);
  expect((await call(APPROVER, 'POST', `/reviews/${second.id}/withdraw`, { reason: 'Enemy situation changed' })).body.state).toBe('revoked');
  const comments = (await call(OWNER, 'GET', `/objects/${task.id}/comments`)).body as { kind: string; body: string }[];
  expect(comments.at(-1)?.body).toBe('Approval withdrawn (revision 1): Enemy situation changed');
});

test('reviews of items a reader cannot see are hidden from them', async () => {
  const plan = await staffedPlan();
  const open = await createIn(plan, 'tasks', 'Open task');
  const secret = await createIn(plan, 'tasks', 'Secret task', { marking: S });
  await submit(plan, open.id);
  const hidden = (await submit(plan, secret.id)).body as Review;
  expect((await reviewsOf(plan, LOW)).map((r) => r.objectId)).toEqual([open.id]);
  expect((await call(LOW, 'POST', `/reviews/${hidden.id}/withdraw`, {})).status).toBe(404);
  // The approver is a viewer in the workspace, and can still decide.
  expect((await decide(hidden.id, 'approve')).body.state).toBe('approved');
});

interface Notice { reason: string; event: string | null; planId: string | null; author: string; body: string; object: { id: string } }
const inbox = async (user: string, plan: string) => ((await call(user, 'GET', '/inbox')).body as Notice[]).filter((n) => n.planId === plan);
const waitingFor = async (user: string, plan: string) =>
  ((await call(user, 'GET', '/reviews/waiting')).body as { reviewId: string; as: string; plan: { id: string }; object: { id: string } }[]).filter((w) => w.plan.id === plan);

test('submitting tells the approver and reviewers; deciding tells the submitter and owners', async () => {
  const plan = await staffedPlan();
  await name(plan, EDITOR, 'owner');
  const task = await createIn(plan, 'tasks', 'Task');
  const review = (await call(OWNER, 'POST', `/plans/${plan}/reviews`, { objectId: task.id, note: 'Ready for you' })).body as Review;
  expect((await inbox(APPROVER, plan))[0]).toMatchObject({ reason: 'review_requested', event: 'submitted', planId: plan, author: OWNER, body: 'Ready for you' });
  expect((await inbox(REVIEWER, plan))[0]).toMatchObject({ event: 'submitted' });
  expect(await inbox(OWNER, plan)).toEqual([]);

  await decide(review.id, 'send_back', 'Needs a purpose');
  for (const user of [OWNER, EDITOR]) {
    expect((await inbox(user, plan))[0]).toMatchObject({ reason: 'decided', event: 'sent_back', body: 'Needs a purpose', author: APPROVER });
  }
  const again = (await submit(plan, task.id)).body as Review;
  await decide(again.id, 'approve');
  await call(APPROVER, 'POST', `/reviews/${again.id}/withdraw`, { reason: 'Superseded by events' });
  expect((await inbox(OWNER, plan)).map((n) => n.event)).toEqual(['revoked', 'approved', 'sent_back']);
  expect(await inbox(APPROVER, plan)).toHaveLength(2);
});

test('waiting lists what needs you, and notices about hidden items stay hidden', async () => {
  const plan = await staffedPlan();
  await name(plan, LOW, 'reviewer');
  const open = await createIn(plan, 'tasks', 'Open task');
  const secret = await createIn(plan, 'tasks', 'Secret task', { marking: S });
  const first = (await submit(plan, open.id)).body as Review;
  await submit(plan, secret.id);
  expect((await waitingFor(APPROVER, plan)).map((w) => [w.as, w.object.id])).toEqual([['approver', open.id], ['approver', secret.id]]);
  expect((await waitingFor(LOW, plan)).map((w) => w.object.id)).toEqual([open.id]);
  expect((await inbox(LOW, plan)).map((n) => n.object.id)).toEqual([open.id]);
  await call(REVIEWER, 'PUT', `/reviews/${first.id}/opinion`, { opinion: 'concur' });
  expect((await waitingFor(REVIEWER, plan)).map((w) => w.object.id)).toEqual([]); // the CUI reviewer cannot see the secret task
  await decide(first.id, 'approve');
  expect((await waitingFor(APPROVER, plan)).map((w) => w.object.id)).toEqual([secret.id]);
});

test("a plan's status follows its own reviews", async () => {
  const plan = await staffedPlan();
  const approval = async () => ((await call(OWNER, 'GET', `/plans?workspaceId=${ws}`)).body as { plan: { id: string }; approval: string }[]).find((p) => p.plan.id === plan)?.approval;
  expect(await approval()).toBe('draft');
  const first = (await submit(plan, plan)).body as Review;
  expect(await approval()).toBe('in_review');
  await decide(first.id, 'approve');
  expect(await approval()).toBe('approved');
  // A later submission that is sent back leaves the earlier approval standing.
  const second = (await submit(plan, plan)).body as Review;
  expect(await approval()).toBe('in_review');
  await decide(second.id, 'send_back', 'Not yet');
  expect(await approval()).toBe('approved');
  await call(APPROVER, 'POST', `/reviews/${first.id}/withdraw`, { reason: 'Mission changed' });
  expect(await approval()).toBe('changes_requested');
});

interface Changes {
  item: { changed: boolean; fields: { field: string; before: unknown; after: unknown }[] | null; content: { op: string; text: string }[] | null };
  dependencies: { object: { id: string; title: string } }[];
  baseline: { slot: string | null; state: string; object: { id: string; title: string } }[] | null;
}
const changesOf = async (review: string, user = OWNER) => (await call(user, 'GET', `/reviews/${review}/changes`)).body as Changes;
const rename = async (id: string, title: string, by = OWNER) => {
  const { body } = await call(by, 'GET', `/objects/${id}`);
  expect((await call(by, 'PATCH', `/objects/${id}`, { expectedRevision: body.revision, title })).status).toBe(200);
};
/** Change notices are sent after the response, so wait for them. */
async function eventually<T>(check: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; ; i += 1) {
    const value = await check();
    if (done(value) || i === 40) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const changeNotices = (user: string, plan: string) => inbox(user, plan).then((all) => all.filter((n) => n.reason === 'changed'));

test("approving the plan records a baseline, and later changes show against it", async () => {
  const plan = await staffedPlan();
  const kept = await createIn(plan, 'tasks', 'Seize the bridge');
  const hidden = await createIn(plan, 'tasks', 'Hidden task', { marking: { level: 'SECRET', caveats: ['NOFORN'] } });
  const review = (await submit(plan, plan)).body as Review;
  await decide(review.id, 'approve');
  const states = (c: Changes) => c.baseline!.map((b) => `${b.object.title}:${b.state}`);
  expect(states(await changesOf(review.id))).toEqual(['Seize the bridge:unchanged', 'Hidden task:not_in_baseline']);
  // The approver is not told the hidden item exists.
  expect(states(await changesOf(review.id, APPROVER))).toEqual(['Seize the bridge:unchanged']);
  expect((await reviewsOf(plan))[0]).toMatchObject({ changed: false, changes: { item: false, dependencies: 0, baseline: 0 } });

  await rename(kept.id, 'Seize the bridge intact');
  await createIn(plan, 'tasks', 'Clear the far bank');
  // A change to the hidden item counts only for those who can see it.
  await rename(hidden.id, 'Hidden task, revised');
  expect(states(await changesOf(review.id))).toEqual([
    'Seize the bridge intact:changed', 'Hidden task, revised:not_in_baseline', 'Clear the far bank:added',
  ]);
  expect((await reviewsOf(plan, APPROVER))[0]).toMatchObject({ changed: true, changes: { baseline: 2 } });

  // The approver hears once; the owner made the changes, so is not told about them.
  const notices = await eventually(() => changeNotices(APPROVER, plan), (n) => n.length > 0);
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ event: 'changed', author: OWNER, object: { id: plan } });
  expect(await changeNotices(OWNER, plan)).toEqual([]);

  // Approving again starts a new baseline.
  const again = (await submit(plan, plan)).body as Review;
  await decide(again.id, 'approve');
  expect(states(await changesOf(again.id))).toEqual(['Clear the far bank:unchanged', 'Seize the bridge intact:unchanged', 'Hidden task, revised:not_in_baseline']);
});

test('the baseline includes items in the plan that fill no slot', async () => {
  const plan = await staffedPlan();
  const notes = (await call(OWNER, 'POST', `/plans/${plan}/items/new`, { type: 'task', title: 'Notes', marking: U })).body;
  const review = (await submit(plan, plan)).body as Review;
  await decide(review.id, 'approve');
  const states = async () => (await changesOf(review.id)).baseline!.map((b) => [b.slot, b.object.title, b.state]);
  expect(await states()).toEqual([[null, 'Notes', 'unchanged']]);
  // Submitting an item that fills no slot works like any other.
  expect((await submit(plan, notes.object.id)).status).toBe(201);
  // Moving it into a slot changes the plan: it leaves its old place and arrives in the new one.
  expect((await call(OWNER, 'POST', `/plans/${plan}/items`, { slot: 'tasks', objectId: notes.object.id })).status).toBe(201);
  expect(await states()).toEqual([[null, 'Notes', 'removed'], ['tasks', 'Notes', 'added']]);
  expect((await reviewsOf(plan)).find((r) => r.id === review.id)).toMatchObject({ changed: true });
});

test("an approval is flagged when what it depends on changes, and each person hears about a change they can see", async () => {
  const plan = await staffedPlan();
  await name(plan, EDITOR, 'owner');
  const task = await createIn(plan, 'tasks', 'Emplace the float bridge');
  const secretInput = await createIn(plan, 'tasks', 'Secret crossing site', { marking: S });
  expect((await call(OWNER, 'POST', '/relationships', { kind: 'depends_on', from: task.id, to: secretInput.id })).status).toBe(201);
  const review = (await submit(plan, task.id)).body as Review;
  await decide(review.id, 'approve');

  await rename(secretInput.id, 'Secret crossing site, moved');
  const forApprover = await eventually(() => changeNotices(APPROVER, plan), (n) => n.length > 0);
  expect(forApprover[0]).toMatchObject({ object: { id: task.id }, body: 'Secret crossing site, moved changed' });
  const reviewed = (await reviewsOf(plan, APPROVER)).find((r) => r.id === review.id)!;
  expect(reviewed).toMatchObject({ changed: true, changes: { item: false, dependencies: 1 } });
  expect((await changesOf(review.id, APPROVER)).dependencies.map((d) => d.object.title)).toEqual(['Secret crossing site, moved']);

  // The CUI owner cannot see the secret task, so is told nothing of it, and sees no changes.
  expect(await changeNotices(EDITOR, plan)).toEqual([]);
  expect((await reviewsOf(plan, EDITOR)).find((r) => r.id === review.id)?.changed).toBe(false);
  expect((await changesOf(review.id, EDITOR)).dependencies).toEqual([]);

  // A change the CUI owner can see reaches them; the approver has already been told.
  await rename(task.id, 'Emplace two float bridges');
  const forEditor = await eventually(() => changeNotices(EDITOR, plan), (n) => n.length > 0);
  expect(forEditor[0]).toMatchObject({ object: { id: task.id }, body: '' });
  expect(await changeNotices(APPROVER, plan)).toHaveLength(1);
  expect((await changesOf(review.id)).item).toMatchObject({
    changed: true, fields: [{ field: 'title', before: 'Emplace the float bridge', after: 'Emplace two float bridges' }], content: null,
  });
});

test('content changed since approval is compared by its text', async () => {
  const plan = await staffedPlan();
  const matrix = await createIn(plan, 'evaluation_criteria', 'Criteria');
  await createIn(plan, 'courses_of_action', 'COA 1');
  await call(OWNER, 'POST', `/plans/${plan}/steps/coa_comparison/actions/compare`);
  const review = (await submit(plan, matrix.id)).body as Review;
  await decide(review.id, 'approve');
  expect((await changesOf(review.id)).item.changed).toBe(false);

  await createIn(plan, 'courses_of_action', 'COA 2');
  await call(OWNER, 'POST', `/plans/${plan}/steps/coa_comparison/actions/compare`);
  const { item } = await changesOf(review.id);
  expect(item.changed).toBe(true);
  // A matrix's text leaves out its options, which name other items, so here the content changed but its text did not.
  expect(item.content!.length).toBeGreaterThan(0);
  expect(item.content!.every((l) => l.op === 'same')).toBe(true);
  expect(await eventually(() => changeNotices(APPROVER, plan), (n) => n.length > 0)).toHaveLength(1);
});
