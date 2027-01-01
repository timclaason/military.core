/** militaryApi inside a host server that has its own routes, error handling and WebSocket plugin. */
import { randomUUID } from 'node:crypto';
import websocket from '@fastify/websocket';
import { API_PREFIX, FRAME, type LiveEvent } from '@military/api';
import { type Db, artifacts, connect, createLive, findUser, frame, migrate, workspaces } from '@military/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { militaryApi } from '../src/index.ts';

const USER = `host-${randomUUID().slice(0, 8)}`;
let db: Db;
let host: FastifyInstance;
let live: ReturnType<typeof createLive>;
const closeLive = vi.fn();

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  await db.query("insert into users (subject, display_name, level, caveats, is_system_admin) values ($1, $1, 'SECRET', '{}', true)", [USER]);

  host = Fastify();
  await host.register(websocket);
  host.setErrorHandler((_error, _request, reply) => reply.status(418).send({ host: 'handled' }));
  host.get('/host/fails', async () => {
    throw new Error('host route');
  });
  host.get('/host/ok', async () => 'ok');

  live = createLive(db, host.log);
  const close = live.close.bind(live);
  live.close = () => {
    closeLive();
    return close();
  };
  await host.register(militaryApi, { db, auth: { mode: 'dev' }, live, rateLimit: { max: 20 } });
  await host.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(async () => {
  await host.close();
  await live.close();
  await db.close();
});

const api = (method: 'GET' | 'POST', url: string, payload?: object) =>
  host.inject({ method, url: `${API_PREFIX}${url}`, headers: { 'x-dev-user': USER }, ...(payload ? { payload } : {}) });

test('serves the API alongside the host routes', async () => {
  expect((await api('GET', '/me')).json()).toMatchObject({ subject: USER });
  expect((await host.inject('/host/ok')).body).toBe('ok');
  expect((await host.inject('/openapi.json')).json().paths).toHaveProperty(`${API_PREFIX}/objects`);
});

test("keeps its error handling to its own routes, and the host's to the host's", async () => {
  expect((await host.inject('/host/fails')).json()).toEqual({ host: 'handled' });
  const refused = await api('POST', '/workspaces', { name: '' });
  expect(refused.statusCode).toBe(400);
  expect(refused.json()).toMatchObject({ error: 'The request is not valid' });
  expect((await api('GET', '/no-such-route')).json()).toEqual({ error: 'Not found' });
});

test("runs live editing on the host's WebSocket plugin", async () => {
  const actor = (await findUser(db, USER))!;
  const workspace = await workspaces.createWorkspace(db, actor, { name: 'Host', kind: 'exercise' });
  const doc = await artifacts.createArtifact(db, actor, live, {
    workspaceId: workspace.id,
    type: 'document',
    title: 'Notes',
    marking: { level: 'UNCLASSIFIED', caveats: [] },
  });
  const { port } = host.server.address() as { port: number };
  const socket = new WebSocket(`ws://127.0.0.1:${port}${API_PREFIX}/live?ticket=${live.issueTicket(actor)}`);
  const events: LiveEvent[] = [];
  socket.on('message', (data, binary) => {
    if (!binary) events.push(JSON.parse(String(data)) as LiveEvent);
  });
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
  socket.send(frame(FRAME.open, doc.id, Y.encodeStateVector(new Y.Doc())));
  await vi.waitFor(() => expect(events).toContainEqual({ t: 'joined', id: doc.id, canEdit: true }));
  socket.close();
});

test('refuses to be registered under a prefix', async () => {
  const prefixed = Fastify();
  prefixed.register(militaryApi, { prefix: '/military', db, auth: { mode: 'dev' }, live });
  await expect(prefixed.ready()).rejects.toThrow('without a prefix');
});

test('leaves a live editing instance it was given for its owner to close', async () => {
  const other = Fastify();
  await other.register(militaryApi, { db, auth: { mode: 'dev' }, live });
  await other.close();
  expect(closeLive).not.toHaveBeenCalled();
});

// Last, since it uses up the limit.
test('rate limits only its own routes', async () => {
  for (let i = 0; i < 30; i += 1) expect((await host.inject('/host/ok')).statusCode).toBe(200);
  const statuses = [];
  for (let i = 0; i < 30; i += 1) statuses.push((await host.inject('/auth/config')).statusCode);
  expect(statuses).toContain(429);
});
