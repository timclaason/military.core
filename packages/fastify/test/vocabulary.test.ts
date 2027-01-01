/** The API running on a vocabulary of its own: civilian levels, workspace kinds, types and process, no MDMP. */
import { API_PREFIX } from '@military/api';
import { type Db, connect, migrate, undefinedTerms } from '@military/core';
import { type VocabularyDef, MILITARY, defineVocabulary, heading, itemTable, paragraph } from '@military/domain';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { militaryApi } from '../src/index.ts';

const basic = MILITARY.process('basic')!;
const civil: VocabularyDef = {
  levels: [
    { name: 'OFFICIAL', background: '#1d70b8', color: '#fff' },
    { name: 'OFFICIAL-SENSITIVE', background: '#d4351c', color: '#fff' },
  ],
  types: [
    ...MILITARY.types.filter((t) => ['document', 'spreadsheet', 'map', 'decision_matrix', 'assumption', 'limitation', 'mission'].includes(t.key)),
    { key: 'plan', label: 'Response plan', fields: [{ key: 'summary', label: 'Summary', kind: 'longtext' }] },
    { ...MILITARY.type('course_of_action')!, label: 'Option' },
    { key: 'hazard', label: 'Hazard', fields: [{ key: 'likelihood', label: 'Likelihood', kind: 'enum', options: ['Low', 'High'] }] },
  ],
  relationships: MILITARY.relationships
    .filter((r) => ['in_plan', 'references', 'depends_on'].includes(r.key))
    .concat({ key: 'exposes', label: 'exposes', to: ['hazard'], affects: 'to' }),
  processes: [{ ...basic, key: 'response', label: 'Response planning', steps: basic.steps.map((s) => ({ ...s, outputs: s.outputs.map((o) => (o.template === 'opord' ? { ...o, template: 'brief' } : o)) })) }],
  workspaceKinds: [{ key: 'agency', label: 'Agency' }, { key: 'incident', label: 'Incident' }],
  documentTemplates: [
    { key: 'blank', label: 'Blank document', outline: [paragraph()] },
    { key: 'brief', label: 'Incident brief', outline: [heading(1, 'Incident brief'), itemTable('hazard', 'likelihood')] },
  ],
  dateTime: 'iso',
};

const PLANNER = 'civil-planner';
const READER = 'civil-reader';
let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  // Its own embedded database, so the terms stored by other test files do not matter.
  db = await connect({ vocabulary: defineVocabulary(civil) });
  await migrate(db);
  await db.query(
    `insert into users (subject, display_name, level, caveats, is_system_admin) values
     ($1, $1, 'OFFICIAL-SENSITIVE', '{}', true), ($2, $2, 'OFFICIAL', '{}', false)`,
    [PLANNER, READER],
  );
  app = Fastify();
  await app.register(militaryApi, { db, auth: { mode: 'dev' }, rateLimit: false });
});
afterAll(async () => {
  await app.close();
  await db.close();
});

const api = (user: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
  app.inject({ method, url: `${API_PREFIX}${url}`, headers: { 'x-dev-user': user }, ...(payload ? { payload } : {}) });

test("serves the installation's vocabulary", async () => {
  const served = (await api(READER, 'GET', '/vocabulary')).json();
  expect(served.levels.map((l: { name: string }) => l.name)).toEqual(['OFFICIAL', 'OFFICIAL-SENSITIVE']);
  expect(served.defaultProcess).toBe('response');
  expect(served.dateTime).toBe('iso');
  expect(defineVocabulary(served).type('course_of_action')?.label).toBe('Option');
  expect((await app.inject(`${API_PREFIX}/vocabulary`)).statusCode).toBe(401);
});

test('works in its own terms and refuses the military ones', async () => {
  expect((await api(PLANNER, 'POST', '/workspaces', { name: 'Flood', kind: 'exercise' })).json()).toMatchObject({ error: 'Unknown workspace kind "exercise"' });
  const workspace = (await api(PLANNER, 'POST', '/workspaces', { name: 'Flood', kind: 'incident' })).json();
  await api(PLANNER, 'PUT', `/workspaces/${workspace.id}/members`, { subject: READER, role: 'viewer' });

  const secret = await api(PLANNER, 'POST', '/objects', { workspaceId: workspace.id, type: 'hazard', title: 'Levee', marking: { level: 'SECRET' } });
  expect(secret.json()).toMatchObject({ error: '"SECRET" is not a level' });
  const risk = await api(PLANNER, 'POST', '/objects', { workspaceId: workspace.id, type: 'risk', title: 'Levee', marking: { level: 'OFFICIAL' } });
  expect(risk.json()).toMatchObject({ error: 'Unknown type "risk"' });

  const hazard = (await api(PLANNER, 'POST', '/objects', {
    workspaceId: workspace.id, type: 'hazard', title: 'Levee breach', data: { likelihood: 'High' }, marking: { level: 'OFFICIAL-SENSITIVE' },
  })).json();
  const open = (await api(PLANNER, 'POST', '/objects', { workspaceId: workspace.id, type: 'hazard', title: 'Road closure', marking: { level: 'OFFICIAL' } })).json();
  const seen = (await api(READER, 'GET', `/objects?workspaceId=${workspace.id}`)).json().map((o: { id: string }) => o.id);
  expect(seen).toContain(open.id);
  expect(seen).not.toContain(hazard.id);

  expect((await api(PLANNER, 'POST', '/relationships', { kind: 'threatens', from: open.id, to: hazard.id })).json()).toMatchObject({ error: 'Unknown relationship kind "threatens"' });
  expect((await api(PLANNER, 'POST', '/relationships', { kind: 'exposes', from: open.id, to: hazard.id })).statusCode).toBe(201);

  const plan = (await api(PLANNER, 'POST', '/objects', { workspaceId: workspace.id, type: 'plan', title: 'Flood response', marking: { level: 'OFFICIAL' } })).json();
  expect((await api(PLANNER, 'GET', `/plans/${plan.id}`)).json().process.key).toBe('response');
  const mdmp = await api(PLANNER, 'POST', '/objects', { workspaceId: workspace.id, type: 'plan', title: 'Other', marking: { level: 'OFFICIAL' }, process: 'mdmp' });
  expect(mdmp.json()).toMatchObject({ error: 'Unknown planning process "mdmp"' });

  const brief = await api(PLANNER, 'POST', '/artifacts', { workspaceId: workspace.id, type: 'document', title: 'Brief', marking: { level: 'OFFICIAL' }, template: 'brief' });
  expect(brief.statusCode).toBe(201);
  const order = await api(PLANNER, 'POST', '/artifacts', { workspaceId: workspace.id, type: 'document', title: 'Order', marking: { level: 'OFFICIAL' }, template: 'opord' });
  expect(order.json()).toMatchObject({ error: 'Unknown template "opord"' });
});

test('grants only levels the vocabulary has', async () => {
  await db.query('update users set is_security_officer = true where subject = $1', [PLANNER]);
  const reader = (await api(PLANNER, 'GET', '/me')).json();
  const people = (await api(PLANNER, 'GET', '/users')).json() as { id: string; subject: string }[];
  const target = people.find((p) => p.subject === READER)!;
  expect(reader.level).toBe('OFFICIAL-SENSITIVE');
  const refused = await api(PLANNER, 'PUT', `/users/${target.id}/clearance`, { level: 'TOP SECRET', caveats: [], reason: 'test' });
  expect(refused.json()).toMatchObject({ error: '"TOP SECRET" is not a level' });
  expect((await api(PLANNER, 'PUT', `/users/${target.id}/clearance`, { level: 'OFFICIAL-SENSITIVE', caveats: [], reason: 'test' })).statusCode).toBe(200);
});

test('will not start on a database that holds terms the vocabulary lacks', async () => {
  const other = await connect({ vocabulary: defineVocabulary(civil) });
  await migrate(other);
  await other.query("insert into users (subject, display_name, level) values ('old', 'Old', 'SECRET')");
  await other.query("insert into workspaces (name, kind) values ('Old', 'exercise')");
  expect(await undefinedTerms(other)).toEqual([
    { term: 'level', value: 'SECRET', table: 'users', count: 1 },
    { term: 'workspace kind', value: 'exercise', table: 'workspaces', count: 1 },
  ]);
  const refused = Fastify();
  await expect(refused.register(militaryApi, { db: other, auth: { mode: 'dev' } }).ready()).rejects.toThrow(
    /level "SECRET" in users \(1\)[\s\S]*workspace kind "exercise" in workspaces \(1\)/,
  );
  await refused.close().catch(() => {});
  const allowed = Fastify();
  await allowed.register(militaryApi, { db: other, auth: { mode: 'dev' }, checkTerms: false }).ready();
  await allowed.close();
  await other.close();
});
