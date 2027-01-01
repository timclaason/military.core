/** The client against a real server (the plugin on an embedded database), as a Node script would use it. */
import { randomUUID } from 'node:crypto';
import type { Me, PlanObject, Workspace } from '@military/api';
import { type Db, connect, migrate } from '@military/core';
import { militaryApi } from '@military/fastify';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, expectTypeOf, test, vi } from 'vitest';
import * as Y from 'yjs';
import { type Channel, LiveClient, RequestError, collaborators, createClient, routes } from '../src/index.ts';

const USER = `client-${randomUUID().slice(0, 8)}`;
let db: Db;
let server: FastifyInstance;
let baseUrl: string;

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  await db.query("insert into users (subject, display_name, level, caveats, is_system_admin) values ($1, 'Client test', 'SECRET', '{}', true)", [USER]);
  server = Fastify();
  await server.register(militaryApi, { db, auth: { mode: 'dev' }, rateLimit: false });
  baseUrl = await server.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(async () => {
  await server.close();
  await db.close();
});

const dev = () => createClient({ baseUrl, credentials: { kind: 'dev', user: () => USER } });

describe('requests', () => {
  test('returns parsed responses', async () => {
    expect(await dev().request<Me>('GET', '/me')).toMatchObject({ subject: USER, level: 'SECRET' });
  });

  test('calls routes from the table, with their parameters, query and body', async () => {
    const client = dev();
    const me = await client.call(routes.me);
    expectTypeOf(me).toEqualTypeOf<Me>();
    expect(me.subject).toBe(USER);
    const made = await client.call(routes.createWorkspace, { body: { name: 'Routes', kind: 'exercise' } });
    expect(await client.call(routes.members, { params: { id: made.id } })).toEqual([expect.objectContaining({ subject: USER, role: 'admin' })]);
    const found = await client.call(routes.objects, { query: { workspaceId: made.id, limit: 5 } });
    expect(found).toEqual([]);
    // @ts-expect-error The route needs its path parameter.
    await expect(client.call(routes.members)).rejects.toThrow('members needs the path parameter id');
  });

  test('reports refusals with the problems the server gave', async () => {
    const error = await dev().request('POST', '/workspaces', { name: '', kind: 'exercise' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ status: 400, issues: [expect.objectContaining({ field: 'name' })] });
  });

  test('sends each kind of credentials the way the server expects', async () => {
    const seen: Record<string, string>[] = [];
    const fake = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string>);
      return new Response('{}', { status: 200 });
    });
    await createClient({ fetch: fake }).request('GET', '/me');
    await createClient({ fetch: fake }).request('POST', '/inbox/read', { ids: [] });
    await createClient({ fetch: fake, credentials: { kind: 'bearer', token: async () => 't0ken' } }).request('GET', '/me');
    expect(seen[0]).toEqual({});
    expect(seen[1]).toEqual({ 'x-military-csrf': '1', 'content-type': 'application/json' });
    expect(seen[2]).toEqual({ authorization: 'Bearer t0ken' });
    expect(fake.mock.calls.map((c) => c[0])).toEqual(['/api/v1/me', '/api/v1/inbox/read', '/api/v1/me']);
  });

  test('says when the session has ended, except for development sign-in', async () => {
    const onSignedOut = vi.fn();
    const fake = async () => new Response(JSON.stringify({ error: 'Sign-in required' }), { status: 401 });
    await expect(createClient({ fetch: fake, onSignedOut }).request('GET', '/me')).rejects.toThrow('Sign-in required');
    await createClient({ fetch: fake, onSignedOut, credentials: { kind: 'dev', user: () => 'x' } }).request('GET', '/me').catch(() => {});
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  test('downloads files with the name the server suggests', async () => {
    const fake = async () =>
      new Response('a,b', { headers: { 'content-disposition': "attachment; filename*=UTF-8''Sync%20matrix.csv" } });
    const file = await createClient({ fetch: fake }).download('/artifacts/x/export?format=csv');
    expect(file.filename).toBe('Sync matrix.csv');
    const urls: string[] = [];
    await createClient({ fetch: async (url) => (urls.push(String(url)), fake()) }).download(routes.exportArtifact, { params: { id: 'x' }, query: { format: 'kml' } });
    expect(urls).toEqual(['/api/v1/artifacts/x/export?format=kml']);
    expect(await file.blob.text()).toBe('a,b');
  });
});

describe('live editing', () => {
  const until = (channel: Channel, ready: (c: Channel) => boolean) =>
    vi.waitFor(() => expect(ready(channel)).toBe(true), { timeout: 5000 });

  test('two clients edit the same document and see each other', async () => {
    const client = dev();
    const [workspace] = await client.request<Workspace[]>('GET', '/workspaces').then(async (list) =>
      list.length ? list : [await client.request<Workspace>('POST', '/workspaces', { name: 'Client test', kind: 'exercise' })],
    );
    const doc = await client.request<PlanObject>('POST', '/artifacts', {
      workspaceId: workspace!.id, type: 'spreadsheet', title: 'Loads', marking: { level: 'UNCLASSIFIED', caveats: [] },
    });
    const a = new LiveClient({ client });
    const b = new LiveClient({ client });
    a.start();
    b.start();
    try {
      const left = a.open(doc.id);
      const right = b.open(doc.id);
      await until(left, (c) => c.ready && c.status === 'open' && c.canEdit);
      await until(right, (c) => c.ready && c.status === 'open');

      left.doc.getMap('test').set('A1', 42);
      await until(right, (c) => c.doc.getMap('test').get('A1') === 42);
      await until(left, (c) => !c.unsaved);
      expect(a.unsaved).toBe(false);

      right.awareness.setLocalStateField('cell', 'A1');
      await vi.waitFor(() => expect(collaborators(left)).toEqual([expect.objectContaining({ name: 'Client test', cell: 'A1' })]));
      a.close(left);
      b.close(right);
    } finally {
      a.stop();
      b.stop();
    }
    // What was saved is there for the next reader.
    const reader = new LiveClient({ client });
    reader.start();
    const again = reader.open(doc.id);
    await until(again, (c) => c.ready && c.doc.getMap('test').get('A1') === 42);
    reader.close(again);
    reader.stop();
    expect(Y.encodeStateVector(again.doc).length).toBeGreaterThan(0);
  });
});
