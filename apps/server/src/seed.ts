/** Loads a fictional exercise. Run with the server stopped when using the embedded database. */
import { mkdir } from 'node:fs/promises';
import {
  type ArtifactKind, type CoaStep, BASE, addOption, blankSheet, cellKey, coaParts, initialContent, mapParts, matrixParts, scoreKey, plainText, readSheet, referencedIds, scopeDocument, sheetParts, toStored,
} from '@military/content';
import { type Level, type ObjectData, MILITARY, mgrsToPosition } from '@military/domain';
import * as Y from 'yjs';
import { type Actor, artifacts, connect, migrate, objects, plans, relationships, reviews, toActor, workspaces } from '@military/core';
import { authConfigFromEnv, vocabularyFromEnv } from './config.ts';

const { storeIndex } = artifacts;
const { createObject, createObjectIn } = objects;
const { addToPlan, setStepStatus } = plans;
const { setPerson } = reviews;
const { createRelationship } = relationships;
const { createWorkspace, setMember } = workspaces;

const vocabulary = vocabularyFromEnv(process.env);
if (authConfigFromEnv(process.env, vocabulary).mode !== 'dev') throw new Error('Seeding is for development only');
const directory = process.env.DATA_DIR ?? new URL('../../../.data/pg', import.meta.url).pathname;
if (!process.env.DATABASE_URL) await mkdir(directory, { recursive: true });
const db = await connect({ url: process.env.DATABASE_URL, directory, vocabulary });
await migrate(db);

const { rows: existing } = await db.query('select 1 from users limit 1');
if (existing.length > 0) {
  console.log('The database already has users; nothing was changed.');
  await db.close();
  process.exit(0);
}

async function user(subject: string, name: string, level: Level, caveats: string[] = [], admin = false): Promise<Actor> {
  const { rows } = await db.query<Parameters<typeof toActor>[0]>(
    // The sample administrator holds both system roles.
    `insert into users (subject, display_name, level, caveats, is_system_admin, is_security_officer) values ($1, $2, $3, $4, $5, $5) returning *`,
    [subject, name, level, caveats, admin],
  );
  return toActor(rows[0]!);
}

// The sample exercise is written in military terms. With another vocabulary, start with an administrator and a workspace.
if (vocabulary !== MILITARY) {
  const top = vocabulary.levelNames.at(-1)!;
  const admin = await user('admin', `Administrator (${top})`, top, [], true);
  const kind = vocabulary.workspaceKinds[0]!;
  await createWorkspace(db, admin, { name: `First ${kind.label.toLowerCase()}`, kind: kind.key });
  console.log('Created an administrator and a workspace. Sign in as admin.');
  await db.close();
  process.exit(0);
}

await db.query(
  `insert into caveats (name, description) values ('NOFORN', 'Not releasable to foreign nationals'), ('REL TO USA, GBR', 'Releasable to the United States and the United Kingdom')`,
);
const planner = await user('planner', 'Lead planner (SECRET//NOFORN)', 'SECRET', ['NOFORN'], true);
await user('logistics', 'Logistics officer (CUI)', 'CUI');
await user('observer', 'Observer (UNCLASSIFIED)', 'UNCLASSIFIED');
await user('commander', 'Commander (SECRET//NOFORN)', 'SECRET', ['NOFORN']);

const command = await createWorkspace(db, planner, { name: 'Notional Brigade', kind: 'command' });
const exercise = await createWorkspace(db, planner, { name: 'Exercise Granite Ford', kind: 'exercise', parentId: command.id });
await setMember(db, planner, exercise.id, 'logistics', 'editor');
await setMember(db, planner, exercise.id, 'observer', 'viewer');
// The commander reads the plan and approves it, without editing.
await setMember(db, planner, exercise.id, 'commander', 'viewer');

// All content is fictional. Markings are exercise data that demonstrates access control.
const add = async (type: string, title: string, data: ObjectData, level: Level = 'UNCLASSIFIED', caveats: string[] = []) =>
  (await createObject(db, planner, { workspaceId: exercise.id, type, title, data, marking: { level, caveats } })).id;
const link = (from: string, kind: string, to: string) => createRelationship(db, planner, { kind, from, to });

const at = (grid: string) => mgrsToPosition(grid)!;
const line = (...grids: string[]) => ({ type: 'LineString', coordinates: grids.map(at) });
const area = (...grids: string[]) => ({ type: 'Polygon', coordinates: [[...grids, grids[0]!].map(at)] });

const mission = await add('mission', 'Secure the Granite River crossing', {
  statement: 'Notional Brigade secures the Granite River crossing no later than 120600Z to allow the division to pass.',
  intentEndState: 'Crossing site secure, both banks held, and the route open to follow-on forces.',
});
const objective = await add('objective', 'OBJ OAK', {
  focus: 'Terrain',
  description: 'High ground overlooking the crossing site.',
  successCriteria: 'Crossing site free of direct fire.',
  location: '11SNV4512',
  shape: area('11SNV45001300', '11SNV46701350', '11SNV47201180', '11SNV45601080', '11SNV44601180'),
  status: 'Not started',
});
const coa = await add('course_of_action', 'COA 1: Northern approach', {
  concept: 'Main effort approaches from the north while a supporting effort fixes attention at the ford.',
  status: 'Developing',
});
const coa2 = await add('course_of_action', 'COA 2: Ford approach', {
  concept: 'Main effort clears the far bank through the ford, then the bridge is emplaced behind it.',
  status: 'Developing',
});
const phase = await add('phase', 'Phase II: Crossing', { order: 2 });
const seize = await add('task', 'Seize OBJ OAK', {
  category: 'Essential',
  purpose: 'Prevent interference with the crossing.',
  start: '2027-03-12T02:00:00Z',
  end: '2027-03-12T05:00:00Z',
});
const bridge = await add('task', 'Emplace float bridge', {
  category: 'Implied',
  start: '2027-03-12T05:00:00Z',
  end: '2027-03-12T09:00:00Z',
});
const infantry = await add('unit', '1st Battalion (notional)', {
  sidc: '10031000161211000000',
  affiliation: 'Friendly',
  echelon: 'Battalion',
  commandRelationship: 'Organic',
  location: '11SNV38501650',
});
const engineers = await add('unit', 'Bridge Company (notional)', {
  sidc: '10031000151407000000',
  affiliation: 'Friendly',
  echelon: 'Company',
  commandRelationship: 'Attached',
  location: '11SNV37000950',
});
const fuel = await add('resource', 'Bulk fuel', { supplyClass: 'III', quantity: 40000, unitOfIssue: 'gallon' }, 'CUI');
const river = await add('assumption', 'River level stays below 1.5 m', { status: 'Unverified', basis: 'Seasonal average' });
const pir = await add(
  'information_requirement',
  'PIR 1: Is the far bank occupied?',
  { category: 'PIR', latestTimeOfValue: '2027-03-12T02:45:00Z' },
  'SECRET',
  ['NOFORN'],
);
const decision = await add('decision_point', 'DP 1: Commit the main effort', {
  decision: 'Cross by the bridge site in the north, or clear the far bank through the ford first.',
  neededBy: '2027-03-12T03:00:00Z',
});
const phaseLine = await add('control_measure', 'PL GRANITE', {
  category: 'Phase line',
  shape: line('11SNV42001800', '11SNV43501400', '11SNV43001050', '11SNV44500600'),
});

await link(objective, 'supports', mission);
await link(seize, 'supports', objective);
await link(bridge, 'supports', mission);
await link(bridge, 'depends_on', seize);
await link(seize, 'part_of', coa);
await link(bridge, 'part_of', phase);
await link(seize, 'assigned_to', infantry);
await link(bridge, 'assigned_to', engineers);
await link(bridge, 'requires', fuel);
await link(bridge, 'assumes', river);
await link(bridge, 'located_at', phaseLine);
await link(pir, 'informs', decision);
await link(decision, 'decides', seize);

// The staff works on the plan together: everyone in the exercise sees it at their own role.
const { id: plan } = await createObject(db, planner, {
  workspaceId: exercise.id,
  type: 'plan',
  title: 'OPLAN 27-01 Granite Ford',
  data: { kind: 'Operation plan', hHour: '2027-03-12T02:00:00Z', summary: 'Secure the Granite River crossing so the division can pass.' },
  marking: { level: 'UNCLASSIFIED', caveats: [] },
  sharing: 'workspace',
});

async function artifact(type: ArtifactKind, title: string, doc: Y.Doc) {
  const input = { workspaceId: exercise.id, type, title, data: {}, marking: { level: 'UNCLASSIFIED' as Level, caveats: [] } };
  const { id } = await db.tx((tx) => createObjectIn(tx, planner, input, Y.encodeStateAsUpdate(doc)));
  await storeIndex(db, planner, id, plainText(type, doc), referencedIds(type, doc));
  return id;
}
const order = new Y.Doc();
Y.applyUpdate(order, initialContent('document', MILITARY.template('opord')!.outline));
// Its tables list the plan's items, and its concept of operations follows the selected course of action.
scopeDocument(order, plan);
const orderId = await artifact('document', 'OPORD 27-01 (draft)', order);

const estimate = new Y.Doc();
blankSheet(estimate);
const grid = readSheet(estimate);
const lines = [
  ['Vehicle', 'Count', 'Gallons per hour', 'Hours', 'Total gallons'],
  ['Heavy', '14', '55', '10', '=B2*C2*D2'],
  ['Medium', '30', '18', '10', '=B3*C3*D3'],
  ['Light', '45', '3', '10', '=B4*C4*D4'],
  ['Total', '=SUM(B2:B4)', '', '', '=SUM(E2:E4)'],
  [],
  ['Fuel on hand', '', '', '', `=PLAN("${fuel}", "quantity")`],
  ['Remaining', '', '', '', '=E7-E5'],
];
estimate.transact(() => {
  lines.forEach((line, r) =>
    line.forEach((input, c) => {
      const key = cellKey(grid.columns[c]!, grid.rows[r]!);
      if (input) sheetParts(estimate).cells.set(key, toStored(input, grid));
      const bold = r === 0 || r === 4;
      if (bold || c === 4) sheetParts(estimate).formats.set(key, { bold, number: c === 4 ? 'integer' : 'general' });
    }),
  );
});
await artifact('spreadsheet', 'Fuel estimate', estimate);

const overlay = new Y.Doc();
Y.applyUpdate(overlay, initialContent('map')!);
overlay.transact(() => {
  const { layers, features, view } = mapParts(overlay);
  const layer = [...layers.keys()][0]!;
  const route = { type: 'LineString' as const, coordinates: ['11SNV38501650', '11SNV41501500', '11SNV45001220'].map(at) };
  features.set('route', { layer, geometry: route, label: 'Route BRASS', color: '#1a7f37', dashed: true });
  features.set('ford', { layer, geometry: { type: 'Point', coordinates: at('11SNV43100900') }, label: 'Ford', color: '#8a5a00' });
  const [lon, lat] = at('11SNV42001200');
  view.set('lon', lon);
  view.set('lat', lat);
  view.set('zoom', 11.3);
});
const overlayId = await artifact('map', 'Operations overlay', overlay);

// Timelines start at H-hour, 120200ZMAR27, when the seizure of OBJ OAK begins.
async function timeline(id: string, build: (doc: Y.Doc) => void) {
  const doc = new Y.Doc();
  doc.transact(() => {
    coaParts(doc).settings.set('hHour', '2027-03-12T02:00:00Z');
    build(doc);
  });
  await db.query('insert into artifact_updates (object_id, data) values ($1, $2)', [id, Buffer.from(Y.encodeStateAsUpdate(doc))]);
  await storeIndex(db, planner, id, plainText('course_of_action', doc), referencedIds('course_of_action', doc));
}
const move = (line: string, object: string, start: number, end: number, grids: string[], note?: string): CoaStep => ({
  line, object, kind: 'move', start, end, route: grids.map(at), ...(note ? { note } : {}),
});
await timeline(coa, (doc) => {
  const { steps, branches } = coaParts(doc);
  steps.set('n1', move(BASE, infantry, 0, 120, ['11SNV41501500', '11SNV45001220'], 'Move along Route BRASS and seize OBJ OAK'));
  steps.set('n2', move(BASE, engineers, 120, 180, ['11SNV41000900', '11SNV42800920'], 'Move to the crossing site and emplace the bridge'));
  branches.set('far-bank', { name: 'Branch A: Clear the far bank first', parent: BASE, at: 60, decision, trigger: 'PIR 1 reports the far bank is occupied' });
  steps.set('a1', move('far-bank', infantry, 60, 150, ['11SNV42500950', '11SNV45001220'], 'Turn south and clear the far bank through the ford'));
  steps.set('a2', move('far-bank', engineers, 180, 240, ['11SNV41000900', '11SNV42800920'], 'Wait until the far bank is clear'));
  branches.set('exploit', { name: 'Sequel: Exploit east', parent: BASE, at: 240, trigger: 'OBJ OAK is secure and the bridge is open' });
  steps.set('s1', move('exploit', infantry, 240, 360, ['11SNV49001300']));
});
await timeline(coa2, (doc) => {
  const { steps, branches } = coaParts(doc);
  steps.set('f1', move(BASE, infantry, 0, 150, ['11SNV40001100', '11SNV42500950', '11SNV45001220'], 'Cross at the ford and seize OBJ OAK'));
  steps.set('f2', move(BASE, engineers, 30, 90, ['11SNV42800920'], 'Emplace the bridge behind the main effort'));
  branches.set('blocked', { name: 'Branch A: Ford blocked', parent: BASE, at: 60, decision, trigger: 'The river is above 1.5 m' });
  steps.set('b1', move('blocked', infantry, 60, 180, ['11SNV41501500', '11SNV45001220'], 'Turn north onto Route BRASS'));
});
await link(seize, 'part_of', coa2);

// The starting criteria are risk (weight 3), speed (2), simplicity (1) and flexibility (2).
const comparison = new Y.Doc();
Y.applyUpdate(comparison, initialContent('decision_matrix')!);
comparison.transact(() => {
  addOption(comparison, 'coa1', coa);
  addOption(comparison, 'coa2', coa2);
  const { scores, settings } = matrixParts(comparison);
  const score = (criterion: string, option: string, value: number, reason: string, extra: object = {}) =>
    scores.set(scoreKey(criterion, option), { score: value, reason, ...extra });
  score('c1', 'coa1', 3, 'The bridge site is overlooked from OBJ OAK until it is seized.', { evidence: [{ object: pir }] });
  score('c1', 'coa2', 4, 'Crossing at the ford avoids the overlooked bridge site, but depends on the river level.', { low: 2, evidence: [{ object: river }] });
  score('c2', 'coa1', 4, 'OBJ OAK is reached by H+2:00 along Route BRASS.', { low: 3, evidence: [{ object: coa, at: 120 }] });
  score('c2', 'coa2', 3, 'The ford route is longer; OBJ OAK is reached by H+2:30.', { evidence: [{ object: coa2, at: 150 }] });
  score('c3', 'coa1', 4, 'One axis, and the bridge follows the main effort.');
  score('c3', 'coa2', 3, 'The bridge is emplaced while the main effort is still crossing.');
  score('c4', 'coa1', 4, 'Branch A and a sequel are planned at DP 1 and H+4:00.');
  score('c4', 'coa2', 2, 'Only one branch, if the ford is blocked.');
  settings.set('recommendation', 'coa1');
  settings.set('rationale', 'Faster and more flexible. Its main risk, the overlooked bridge site, is reduced once OBJ OAK is seized.');
});
const comparisonId = await artifact('decision_matrix', 'COA comparison', comparison);

// The plan follows MDMP. The staff has finished the war game and is comparing the courses of action.
const slots: [string, string][] = [
  ['mission', mission], ['tasks', seize], ['tasks', bridge], ['assumptions', river], ['information_requirements', pir],
  ['evaluation_criteria', comparisonId], ['environment', overlayId], ['courses_of_action', coa], ['courses_of_action', coa2],
  ['decision_points', decision], ['order', orderId],
];
for (const [slot, objectId] of slots) await addToPlan(db, planner, plan, { slot, objectId });
// They were made before the plan, for the story's sake; they belong to it, as if made in it.
await db.query(
  `update objects set plan_id = $1 where plan_id is null and id in (select from_id from relationships where kind = 'in_plan' and to_id = $1)`,
  [plan],
);
for (const step of ['receipt', 'mission_analysis', 'coa_development', 'coa_analysis']) await setStepStatus(db, planner, plan, step, 'Done');
await setStepStatus(db, planner, plan, 'coa_comparison', 'In progress');
await setPerson(db, planner, plan, { subject: 'commander', role: 'approver', assigned: true });
await setPerson(db, planner, plan, { subject: 'logistics', role: 'reviewer', assigned: true });

console.log('Loaded Exercise Granite Ford. Sign in as planner, logistics, observer or commander.');
await db.close();
