import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { parseMarking } from '../src/config.ts';
import { type Db, connect, migrate } from '@military/core';

let db: Db;
let app: FastifyInstance;
const run = randomUUID().slice(0, 8);
const RUN = run.toUpperCase();
const [SYS, SEC, LOWSEC, WSADMIN, PERSON, LEFT] = ['sys', 'sec', 'lowsec', 'wsadmin', 'person', 'left'].map((n) => `admin-${n}-${run}`) as [
  string, string, string, string, string, string,
];
/** A caveat in the list that the security officer holds, and one the officer holds that is not in the list. */
const LISTED = `TEST ${RUN}`;
const UNLISTED = `STRAY ${RUN}`;
const ids: Record<string, string> = {};

async function call(user: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) {
  const response = await app.inject({ method, url: `/api/v1${url}`, headers: { 'x-dev-user': user }, ...(payload ? { payload } : {}) });
  return { status: response.statusCode, body: response.json() };
}
const clearance = (by: string, who: string, level: string, caveats: string[], reason = 'Cleared by the unit') =>
  call(by, 'PUT', `/users/${ids[who]}/clearance`, { level, caveats, reason });
const accessOf = async (who: string) => (await db.query<{ level: string; caveats: string[] }>('select level, caveats from users where subject = $1', [who])).rows[0];
const lastAudit = async (action: string) =>
  JSON.parse((await db.query<{ detail: string }>('select detail from audit_events where action = $1 order by id desc limit 1', [action])).rows[0]!.detail);

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  app = await buildApp({ db, auth: { mode: 'dev' }, rateLimitPerMinute: 100_000 });
  await db.query('insert into caveats (name) values ($1)', [LISTED]);
  for (const [subject, level, caveats, sys, sec] of [
    [SYS, 'SECRET', [], true, false],
    [SEC, 'SECRET', [LISTED, UNLISTED], false, true],
    [LOWSEC, 'CUI', [], false, true],
    [WSADMIN, 'CUI', [], false, false],
    [PERSON, 'UNCLASSIFIED', [], false, false],
    [LEFT, 'UNCLASSIFIED', [], false, false],
  ] as const) {
    const { rows } = await db.query<{ id: string }>(
      'insert into users (subject, display_name, email, level, caveats, is_system_admin, is_security_officer) values ($1, $1, $2, $3, $4, $5, $6) returning id',
      [subject, `${subject}@example.test`, level, caveats, sys, sec],
    );
    ids[subject] = rows[0]!.id;
  }
});
afterAll(async () => {
  await app.close();
  await db.close();
});

test('a security officer grants clearance, but never more than they hold, and never to themselves', async () => {
  expect((await clearance(SEC, PERSON, 'SECRET', [LISTED])).status).toBe(200);
  expect(await accessOf(PERSON)).toEqual({ level: 'SECRET', caveats: [LISTED] });
  expect(await lastAudit('user.clearance_changed')).toEqual({
    from: { level: 'UNCLASSIFIED', caveats: [] }, to: { level: 'SECRET', caveats: [LISTED] }, reason: 'Cleared by the unit',
  });
  // A CUI officer cannot raise anyone to SECRET, but can take access away, including caveats they lack.
  expect((await clearance(LOWSEC, LEFT, 'SECRET', [])).status).toBe(403);
  expect((await clearance(LOWSEC, PERSON, 'CUI', [])).status).toBe(200);
  expect(await accessOf(PERSON)).toEqual({ level: 'CUI', caveats: [] });
  expect((await clearance(LOWSEC, PERSON, 'CUI', [LISTED])).status).toBe(403);
  // Only listed caveats; only security officers; never their own; always with a reason.
  expect((await clearance(SEC, PERSON, 'CUI', [UNLISTED])).body.error).toContain('Not in the list of caveats');
  expect((await clearance(SYS, PERSON, 'CUI', [])).status).toBe(403);
  expect((await clearance(SEC, SEC, 'TOP SECRET', [])).status).toBe(422);
  expect((await clearance(SEC, PERSON, 'CUI', [], ' ')).status).toBe(400);
});

test('system administrators set system roles, but not their own', async () => {
  const roles = (by: string, who: string, isSystemAdmin: boolean, isSecurityOfficer: boolean) =>
    call(by, 'PUT', `/users/${ids[who]}/roles`, { isSystemAdmin, isSecurityOfficer, reason: 'New security manager' });
  expect((await roles(SYS, LEFT, false, true)).status).toBe(200);
  expect((await call(LEFT, 'GET', '/me')).body).toMatchObject({ isSecurityOfficer: true, isSystemAdmin: false });
  expect((await roles(SYS, LEFT, false, false)).status).toBe(200);
  expect((await roles(SEC, LEFT, true, true)).status).toBe(403);
  expect((await roles(SYS, SYS, false, false)).status).toBe(422);
  expect(await lastAudit('user.roles_changed')).toMatchObject({ to: { isSystemAdmin: false, isSecurityOfficer: false }, reason: 'New security manager' });
});

test('the people list shows access, roles, workspaces and sessions, with filters', async () => {
  const people = async (by: string, query = '') => call(by, 'GET', `/admin/people?q=${run}${query}`);
  const all = (await people(SYS)).body as { subject: string; workspaces: unknown[]; openSessions: number; email: string }[];
  expect(all.map((p) => p.subject)).toEqual(expect.arrayContaining([SYS, SEC, PERSON]));
  expect(all.find((p) => p.subject === SEC)).toMatchObject({ level: 'SECRET', isSecurityOfficer: true, disabled: false, openSessions: 0, email: `${SEC}@example.test` });
  expect((await people(SEC)).status).toBe(200);
  expect((await people(WSADMIN)).status).toBe(403);

  const ws = (await call(SYS, 'POST', '/workspaces', { name: `People ${run}`, kind: 'exercise' })).body.id;
  await call(SYS, 'PUT', `/workspaces/${ws}/members`, { subject: PERSON, role: 'viewer' });
  const waiting = ((await people(SYS, '&filter=waiting')).body as { subject: string }[]).map((p) => p.subject);
  expect(waiting).toContain(LEFT);
  expect(waiting).not.toContain(PERSON);
  expect(((await people(SYS)).body as { subject: string; workspaces: { name: string; role: string }[] }[]).find((p) => p.subject === PERSON)?.workspaces)
    .toEqual([{ id: ws, name: `People ${run}`, role: 'viewer' }]);
  // Search matches email too, and treats wildcards as text.
  expect(((await call(SYS, 'GET', `/admin/people?q=${PERSON}@example`)).body as unknown[]).length).toBe(1);
  expect((await call(SYS, 'GET', '/admin/people?q=%25%25%25')).body).toEqual([]);

  await call(SYS, 'PUT', `/users/${ids[LEFT]}/disabled`, { disabled: true, reason: 'Left the unit' });
  const disabled = ((await people(SYS, '&filter=disabled')).body as { subject: string }[]).map((p) => p.subject);
  expect(disabled).toEqual([LEFT]);
  const ended = await call(SYS, 'POST', `/users/${ids[PERSON]}/sessions/end`, { reason: 'Lost laptop' });
  expect(ended).toEqual({ status: 200, body: { ended: 0 } });
  expect((await call(SEC, 'POST', `/users/${ids[PERSON]}/sessions/end`, { reason: 'x' })).status).toBe(403);
});

test('workspace admins find people by name only; system administrators can name admins but not themselves', async () => {
  const ws = (await call(SYS, 'POST', '/workspaces', { name: `Ops ${run}`, kind: 'operation' })).body.id;
  const child = (await call(SYS, 'POST', '/workspaces', { name: `Cell ${run}`, kind: 'planning_team', parentId: ws })).body.id;
  await call(SYS, 'PUT', `/workspaces/${child}/members`, { subject: WSADMIN, role: 'admin' });
  // The system administrator leaves, so they are not a member, as in a workspace whose admins have all left.
  expect((await call(SYS, 'PUT', `/workspaces/${child}/members`, { subject: SYS, role: null })).status).toBe(200);

  const found = (await call(WSADMIN, 'GET', `/directory?q=${run}`)).body as Record<string, unknown>[];
  expect(found.length).toBeGreaterThan(0);
  expect(Object.keys(found[0]!).sort()).toEqual(['displayName', 'subject']);
  expect(found.map((p) => p.subject)).not.toContain(LEFT);
  expect((await call(WSADMIN, 'GET', '/directory?q=a')).body).toEqual([]);
  expect((await call(PERSON, 'GET', `/directory?q=${run}`)).status).toBe(403);

  // A workspace admin sees what they administer, and not the parent they do not.
  const mine = (await call(WSADMIN, 'GET', '/admin/workspaces')).body as { id: string; parentId: string | null; admins: { subject: string }[] }[];
  expect(mine.find((w) => w.id === child)).toMatchObject({ parentId: null, admins: [{ subject: WSADMIN }], role: 'admin' });
  expect(mine.some((w) => w.id === ws)).toBe(false);
  const every = (await call(SYS, 'GET', '/admin/workspaces')).body as { id: string; parentId: string | null; role: string | null }[];
  expect(every.find((w) => w.id === child)).toMatchObject({ parentId: ws, role: null });

  const name = (subject: string, role: string | null) => call(SYS, 'PUT', `/workspaces/${child}/members`, { subject, role });
  expect((await name(PERSON, 'admin')).status).toBe(200);
  expect((await name(PERSON, 'viewer')).status).toBe(403);
  expect((await name(WSADMIN, null)).status).toBe(403);
  expect((await name(SYS, 'admin')).status).toBe(403);
  // Naming admins gives the system administrator no access to the content.
  expect((await call(SYS, 'GET', `/objects?workspaceId=${child}`)).body).toEqual([]);
  expect((await call(SEC, 'PUT', `/workspaces/${child}/members`, { subject: PERSON, role: 'admin' })).status).toBe(404);
});

test('security officers keep the list of caveats; one in use cannot be removed', async () => {
  const name = `REL TO USA, ${RUN}`;
  const added = await call(SEC, 'POST', '/caveats', { name: `REL  TO USA,   ${RUN}`, description: 'Releasable to a test country' });
  expect(added).toMatchObject({ status: 201, body: { name, inUse: false } });
  expect((await call(SEC, 'POST', '/caveats', { name })).status).toBe(409);
  expect((await call(SEC, 'POST', '/caveats', { name: 'bad//caveat' })).status).toBe(422);
  expect((await call(SYS, 'POST', '/caveats', { name: `OTHER ${RUN}` })).status).toBe(403);
  const list = (await call(PERSON, 'GET', '/caveats')).body as { name: string; inUse: boolean }[];
  expect(list.find((c) => c.name === LISTED)?.inUse).toBe(true);
  expect(list.find((c) => c.name === name)?.inUse).toBe(false);
  expect((await call(SEC, 'DELETE', `/caveats/${encodeURIComponent(LISTED)}`)).status).toBe(409);
  expect((await call(SEC, 'DELETE', `/caveats/${encodeURIComponent(name)}`)).status).toBe(200);
  expect((await call(SEC, 'DELETE', `/caveats/${encodeURIComponent(name)}`)).status).toBe(404);
});

test('the first administrator can be given access, since nobody else can grant it yet', () => {
  expect(parseMarking('SECRET//NOFORN', 'X')).toEqual({ level: 'SECRET', caveats: ['NOFORN'] });
  expect(parseMarking('TOP SECRET', 'X')).toEqual({ level: 'TOP SECRET', caveats: [] });
  expect(() => parseMarking('SEKRET', 'X')).toThrow();
  expect(() => parseMarking('SECRET//no forn', 'X')).toThrow();
});

test('the audit log: system administrators read all of it; workspace admins read their workspaces, with titles they can see', async () => {
  const ws = (await call(SYS, 'POST', '/workspaces', { name: `Audit ${run}`, kind: 'exercise' })).body.id as string;
  expect((await call(SYS, 'PUT', `/workspaces/${ws}/members`, { subject: WSADMIN, role: 'admin' })).status).toBe(200);
  const item = (by: string, title: string, level: string) =>
    call(by, 'POST', '/objects', { workspaceId: ws, type: 'assumption', title, data: {}, marking: { level, caveats: [] } });
  const secret = (await item(SYS, `Secret assumption ${run}`, 'SECRET')).body.id as string;
  const open = (await item(WSADMIN, `Open assumption ${run}`, 'CUI')).body.id as string;
  type Read = { events: { action: string; resourceId: string; workspace: { id: string } | null; actor: { subject: string } | null }[]; titles: Record<string, { title: string }>; people: Record<string, string> };
  const read = async (user: string, query: string) => (await call(user, 'GET', `/admin/audit?${query}`)) as { status: number; body: Read };

  // Titles appear only for items the reader may see; the event itself is listed either way.
  const admin = await read(WSADMIN, `workspaceId=${ws}`);
  expect(admin.body.events.filter((e) => e.action === 'object.created').map((e) => e.resourceId).sort()).toEqual([secret, open].sort());
  expect(admin.body.titles[open]?.title).toBe(`Open assumption ${run}`);
  expect(admin.body.titles[secret]).toBeUndefined();
  expect((await read(SYS, `workspaceId=${ws}`)).body.titles[secret]?.title).toBe(`Secret assumption ${run}`);

  // A workspace admin sees no deployment-wide events, and nothing from workspaces they do not administer.
  const everything = (await read(WSADMIN, 'limit=500')).body.events;
  expect(everything.every((e) => e.workspace !== null)).toBe(true);
  expect((await read(WSADMIN, `action=user.clearance_changed`)).body.events).toEqual([]);
  const other = (await call(SYS, 'POST', '/workspaces', { name: `Elsewhere ${run}`, kind: 'project' })).body.id as string;
  expect((await read(WSADMIN, `workspaceId=${other}`)).status).toBe(404);
  // Security officers grant access but do not read the log, unless they also administer something.
  expect((await read(LOWSEC, '')).status).toBe(403);
  expect((await call(WSADMIN, 'GET', '/admin/audit/actions')).body).not.toContain('user.clearance_changed');
  expect((await call(SYS, 'GET', '/admin/audit/actions')).body).toContain('user.clearance_changed');

  // A person filter finds what they did and what was done to them, named by their display name.
  const person = (await read(SYS, `person=${PERSON}&action=user.clearance_changed`)).body;
  expect(person.events.length).toBeGreaterThanOrEqual(2);
  expect(person.events.every((e) => e.resourceId === ids[PERSON])).toBe(true);
  expect(person.people[ids[PERSON]!]).toBe(PERSON);
  expect((await read(SYS, `person=${WSADMIN}&workspaceId=${ws}`)).body.events.map((e) => e.action)).toEqual(['object.created', 'member.set']);
  expect((await read(SYS, `person=nobody-${run}`)).body.events).toEqual([]);
  // People named in an event's detail are named too.
  await call(SYS, 'PUT', `/users/${ids[PERSON]}/disabled`, { disabled: false, reason: ids[WSADMIN]! });
  const named = (await read(SYS, `person=${PERSON}&action=user.enabled&limit=1`)).body;
  expect(named.people[ids[WSADMIN]!]).toBe(WSADMIN);

  // Dates, and paging back with `before`.
  const later = new Date(Date.now() + 60_000).toISOString();
  expect((await read(SYS, `workspaceId=${ws}&from=${encodeURIComponent(later)}`)).body.events).toEqual([]);
  const first = (await read(SYS, `workspaceId=${ws}&limit=1`)).body.events;
  const id = (first[0] as unknown as { id: number }).id;
  const next = (await read(SYS, `workspaceId=${ws}&limit=1&before=${id}`)).body.events as unknown as { id: number }[];
  expect(next[0]!.id).toBeLessThan(id);
  expect((await read(SYS, 'from=yesterday')).status).toBe(400);

  // Audit readers can find people who have left, to read their history.
  const left = (await call(SYS, 'GET', `/directory?q=${LEFT}&includeDisabled=true`)).body as { subject: string }[];
  expect(left.map((p) => p.subject)).toEqual([LEFT]);
  expect((await call(SYS, 'GET', `/directory?q=${LEFT}`)).body).toEqual([]);
});
