/** The plugin serves the route table in @military/api: every route in it, and no REST route that it lacks. */
import { API_PREFIX, routes } from '@military/api';
import { type Db, connect, migrate } from '@military/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { handle, militaryApi } from '../src/index.ts';

let db: Db;
let app: FastifyInstance;
const served = new Set<string>();

beforeAll(async () => {
  db = await connect({});
  await migrate(db);
  app = Fastify();
  app.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) if (method !== 'HEAD') served.add(`${method} ${r.url}`);
  });
  await app.register(militaryApi, { db, auth: { mode: 'dev' }, rateLimit: false });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await db.close();
});

const at = (r: (typeof routes)[keyof typeof routes]) => `${r.method} ${/^\/(auth|dev)\//.test(r.path) ? '' : API_PREFIX}${r.path}`;

test('serves every route in the table, and nothing else but the socket and the OpenAPI document', () => {
  // Signing out belongs to single sign-on, which these tests do not set up (see signin.test.ts).
  const table = Object.values(routes).filter((r) => r !== routes.logout).map(at);
  expect([...served].filter((r) => !table.includes(r)).sort()).toEqual([`GET ${API_PREFIX}/live`, 'GET /openapi.json']);
  expect(table.filter((r) => !served.has(r))).toEqual([]);
});

test('names each operation in the OpenAPI document after its route', async () => {
  const doc = (await app.inject('/openapi.json')).json<{ paths: Record<string, Record<string, { operationId?: string }>> }>();
  const object = doc.paths[`${API_PREFIX}/objects/{id}`];
  expect(object?.get?.operationId).toBe('object');
  expect(object?.patch?.operationId).toBe('updateObject');
  expect(doc.paths['/auth/config']).toBeUndefined();
});

test('sets the status a route says it returns', async () => {
  await db.query("insert into users (subject, display_name, level, caveats, is_system_admin) values ('routes-admin', 'Routes test', 'SECRET', '{}', true)");
  const as = { 'x-dev-user': 'routes-admin' };
  const made = await app.inject({ method: 'POST', url: `${API_PREFIX}/workspaces`, headers: as, payload: { name: 'Routes', kind: 'exercise' } });
  expect(made.statusCode).toBe(201);
  expect((await app.inject({ url: `${API_PREFIX}/workspaces`, headers: as })).statusCode).toBe(200);
  // A refusal keeps its own status rather than the route's.
  expect((await app.inject({ method: 'POST', url: `${API_PREFIX}/workspaces`, headers: as, payload: { name: '' } })).statusCode).toBe(400);
});

test('refuses a route registered in the wrong place', async () => {
  const other = Fastify();
  expect(() => handle(other, routes.me, () => ({}) as never)).toThrow(`Register me under a prefix such as ${API_PREFIX}`);
  await other.register(async (api) => expect(() => handle(api, routes.authConfig, () => ({ mode: 'dev', notice: null }))).toThrow('Register authConfig at the root'), { prefix: API_PREFIX });
  await other.close();
});
