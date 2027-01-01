import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { BASE, addLayer, addOption, coaParts, matrixParts, scoreKey, mapParts, readMap, readSheet, sheetParts, toStored } from '@military/content';
import { strFromU8, unzipSync } from 'fflate';
import type { FastifyInstance } from 'fastify';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { buildApp } from '../src/app.ts';
import { type Db, artifacts, connect, frame, migrate } from '@military/core';
import { FRAME } from '@military/api';

let db: Db;
let app: FastifyInstance;
let port: number;
let ws: string;
const run = randomUUID().slice(0, 8);
const [ADMIN, EDITOR, VIEWER, OUTSIDER] = ['admin', 'editor', 'viewer', 'outsider'].map((n) => `${n}-${run}`) as [
  string, string, string, string,
];
const ids: Record<string, string> = {};

async function raw(user: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  return app.inject({ method, url: `/api/v1${url}`, headers: { 'x-dev-user': user }, ...(payload ? { payload } : {}) });
}
async function call(...args: Parameters<typeof raw>) {
  const response = await raw(...args);
  return { status: response.statusCode, body: response.json() };
}
const U = { level: 'UNCLASSIFIED', caveats: [] };
const S = { level: 'SECRET', caveats: [] };
const create = async (type: string, title: string, marking: object = U, data: object = {}): Promise<string> =>
  (await call(ADMIN, 'POST', '/objects', { workspaceId: ws, type, title, marking, data })).body.id;
const until = (check: () => unknown) => vi.waitFor(async () => expect(await check()).toBeTruthy(), { timeout: 5000, interval: 10 });

/** A minimal client for the live protocol. */
class Client {
  readonly doc = new Y.Doc();
  readonly events: { t: string; id?: string; ids?: string[]; canEdit?: boolean; count?: number }[] = [];
  readonly cursors: [number, { user?: { name: string } } | null][] = [];
  readonly socket: WebSocket;
  closeCode = 0;
  sent = 0;
  constructor(ticket: string) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/api/v1/live?ticket=${ticket}`);
    this.socket.binaryType = 'arraybuffer';
    this.socket.onclose = (e) => (this.closeCode = e.code);
    this.socket.onmessage = ({ data }) => {
      if (typeof data === 'string') return void this.events.push(JSON.parse(data));
      const bytes = new Uint8Array(data as ArrayBuffer);
      const payload = bytes.slice(37);
      if (bytes[0] === FRAME.update) Y.applyUpdate(this.doc, payload, this);
      if (bytes[0] === FRAME.cursor) {
        const d = decoding.createDecoder(payload);
        for (let n = decoding.readVarUint(d); n > 0; n -= 1) {
          const client = decoding.readVarUint(d);
          decoding.readVarUint(d);
          this.cursors.push([client, JSON.parse(decoding.readVarString(d))]);
        }
      }
    };
  }
  static async open(user: string): Promise<Client> {
    const client = new Client((await call(user, 'POST', '/live/ticket')).body.ticket);
    clients.push(client);
    await until(() => client.socket.readyState === WebSocket.OPEN);
    return client;
  }
  async join(id: string): Promise<this> {
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== this) this.send(FRAME.update, id, update);
    });
    this.send(FRAME.open, id, Y.encodeStateVector(this.doc));
    await until(() => this.events.some((e) => e.id === id && (e.t === 'joined' || e.t === 'closed')));
    return this;
  }
  send(type: number, id: string, payload: Uint8Array) {
    if (type === FRAME.update) this.sent += 1;
    this.socket.send(new Uint8Array(frame(type, id, payload)));
  }
  saved = () => until(() => this.events.some((e) => e.t === 'saved' && e.count === this.sent));
  set = (key: string, value: string) => sheetParts(this.doc).cells.set(key, value);
  get = (key: string) => sheetParts(this.doc).cells.get(key);
  has = (t: string) => this.events.some((e) => e.t === t);
}
const clients: Client[] = [];

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  app = await buildApp({ db, auth: { mode: 'dev' }, rateLimitPerMinute: 100_000 });
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as AddressInfo).port;
  for (const [subject, level, admin] of [[ADMIN, 'SECRET', true], [EDITOR, 'CUI', false], [VIEWER, 'UNCLASSIFIED', false], [OUTSIDER, 'SECRET', false]]) {
    const { rows } = await db.query<{ id: string }>(
      'insert into users (subject, display_name, level, is_system_admin) values ($1, $1, $2, $3) returning id',
      [subject, level, admin],
    );
    ids[subject as string] = rows[0]!.id;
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
afterEach(() => {
  for (const c of clients.splice(0)) c.socket.close();
});

test('edits reach other people and are stored before they are reported saved', async () => {
  const id = await create('spreadsheet', 'Sheet');
  const [a, b] = [await (await Client.open(ADMIN)).join(id), await (await Client.open(EDITOR)).join(id)];
  expect(readSheet(a.doc).rows).toHaveLength(100);
  a.set('x:1', 'from a');
  b.set('x:2', 'from b');
  await a.saved();
  const stored = new Y.Doc();
  for (const u of await artifacts.loadContent(db, id)) Y.applyUpdate(stored, u);
  expect(sheetParts(stored).cells.get('x:1')).toBe('from a');
  await until(() => a.get('x:2') === 'from b' && b.get('x:1') === 'from a');
});

test('a ticket works once, and only for a signed-in user', async () => {
  const { ticket } = (await call(ADMIN, 'POST', '/live/ticket')).body;
  const first = new Client(ticket);
  await until(() => first.socket.readyState === WebSocket.OPEN);
  const second = new Client(ticket);
  await until(() => second.closeCode === 4401);
  const guess = new Client('guess');
  await until(() => guess.closeCode === 4401);
  first.socket.close();
  expect((await call('nobody', 'POST', '/live/ticket')).status).toBe(401);
});

test('people without access cannot open an artifact', async () => {
  const secret = await create('spreadsheet', 'Secret sheet', S);
  const open = await create('spreadsheet', 'Open sheet');
  const task = await create('task', 'Not an artifact');
  for (const [user, id] of [[EDITOR, secret], [OUTSIDER, open], [EDITOR, randomUUID()], [ADMIN, task]] as const) {
    const c = await (await Client.open(user)).join(id);
    expect(c.has('closed')).toBe(true);
    expect(readSheet(c.doc).rows).toHaveLength(0);
  }
});

test('viewers follow along but their edits are refused', async () => {
  const id = await create('spreadsheet', 'Sheet');
  const [a, v] = [await (await Client.open(ADMIN)).join(id), await (await Client.open(VIEWER)).join(id)];
  expect(v.events.find((e) => e.t === 'joined')!.canEdit).toBe(false);
  v.set('x:1', 'sneaky');
  a.set('x:2', 'allowed');
  await a.saved();
  await until(() => v.get('x:2') === 'allowed');
  expect(a.get('x:1')).toBeUndefined();
});

test('raising the marking cuts off people who are connected', async () => {
  const id = await create('spreadsheet', 'Sheet');
  const [a, b] = [await (await Client.open(ADMIN)).join(id), await (await Client.open(EDITOR)).join(id)];
  await call(ADMIN, 'PATCH', `/objects/${id}`, { expectedRevision: 1, marking: S });
  await until(() => b.has('closed'));
  a.set('x:1', 'secret');
  b.set('x:2', 'late edit');
  await a.saved();
  expect(b.get('x:1')).toBeUndefined();
  expect(a.get('x:2')).toBeUndefined();
});

test('losing a role or membership applies to open connections', async () => {
  const id = await create('spreadsheet', 'Sheet');
  const b = await (await Client.open(EDITOR)).join(id);
  await call(ADMIN, 'PUT', `/workspaces/${ws}/members`, { subject: EDITOR, role: 'viewer' });
  await until(() => b.events.some((e) => e.t === 'joined' && e.canEdit === false));
  await call(ADMIN, 'PUT', `/workspaces/${ws}/members`, { subject: EDITOR, role: null });
  await until(() => b.has('closed'));
});

test('nobody can appear under another name', async () => {
  const id = await create('spreadsheet', 'Sheet');
  const [a, b] = [await (await Client.open(ADMIN)).join(id), await (await Client.open(EDITOR)).join(id)];
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, 1);
  encoding.writeVarUint(e, 42);
  encoding.writeVarUint(e, 1);
  encoding.writeVarString(e, JSON.stringify({ user: { name: 'The Commander' }, cell: 'x:1' }));
  b.send(FRAME.cursor, id, encoding.toUint8Array(e));
  await until(() => a.cursors.length > 0);
  expect(a.cursors[0]![1]!.user!.name).toBe(EDITOR);
  b.socket.close();
  await until(() => a.cursors.some(([client, state]) => client === 42 && state === null));
});

test('malformed frames close only the connection that sent them', async () => {
  const id = await create('spreadsheet', 'Sheet');
  const [a, b] = [await (await Client.open(ADMIN)).join(id), await (await Client.open(EDITOR)).join(id)];
  b.send(FRAME.update, id, new Uint8Array([255, 255, 255, 1, 2]));
  await until(() => b.closeCode === 1008);
  a.set('x:1', 'still fine');
  await a.saved();
});

test('change events go only to people who can see the item', async () => {
  const [a, b] = [await Client.open(ADMIN), await Client.open(EDITOR)];
  const secret = await create('task', 'Secret', S);
  const open = await create('task', 'Open');
  const saw = (c: Client, id: string) => c.events.some((e) => e.t === 'changed' && e.ids!.includes(id));
  await until(() => saw(a, secret) && saw(a, open) && saw(b, open));
  expect(saw(b, secret)).toBe(false);
  // Someone who loses sight of an item is told, so it can be removed from their screen.
  b.events.length = 0;
  await call(ADMIN, 'PATCH', `/objects/${open}`, { expectedRevision: 1, marking: S });
  await until(() => saw(b, open));
});

test('content is searchable, and references to plan items are tracked', async () => {
  const fuel = await create('resource', 'Fuel', U, { quantity: 40 });
  const secret = await create('resource', 'Hidden', S, { quantity: 7 });
  const id = await create('spreadsheet', 'Sheet');
  const b = await (await Client.open(EDITOR)).join(id);
  const key = `${readSheet(b.doc).columns[0]}:${readSheet(b.doc).rows[0]}`;
  b.set(key, `=PLAN("${fuel}","quantity")+PLAN("${secret}","quantity")&"xylophone"`);
  const related = async (o: string) => (await call(ADMIN, 'GET', `/objects/${o}/relationships`)).body;
  await until(async () => (await related(fuel)).length === 1);
  const [link] = await related(fuel);
  expect(link).toMatchObject({ kind: 'references', direction: 'in', object: { id } });
  // The editor cannot see this item, so naming its ID does not link it.
  expect(await related(secret)).toEqual([]);
  expect((await call(ADMIN, 'GET', `/objects/${fuel}/impact`)).body.affected[0].object.id).toBe(id);
  expect((await call(ADMIN, 'GET', `/objects?workspaceId=${ws}&q=xylophone`)).body).toHaveLength(1);

  expect((await call(ADMIN, 'DELETE', `/relationships/${link.id}`)).status).toBe(422);
  expect((await call(ADMIN, 'POST', '/relationships', { kind: 'references', from: id, to: fuel })).status).toBe(422);
  b.set(key, 'no longer');
  await until(async () => (await related(fuel)).length === 0);
});

test('versions can be saved, read and restored while people are connected', async () => {
  const id = await create('spreadsheet', 'Sheet');
  const a = await (await Client.open(ADMIN)).join(id);
  const { columns, rows } = readSheet(a.doc);
  const key = `${columns[0]}:${rows[0]}`;
  a.set(key, 'first');
  await a.saved();
  expect((await call(VIEWER, 'POST', `/artifacts/${id}/versions`, { note: 'x' })).status).toBe(403);
  expect((await call(EDITOR, 'POST', `/artifacts/${id}/versions`, { note: 'Baseline' })).status).toBe(201);
  a.set(key, 'second');
  await a.saved();
  expect((await call(VIEWER, 'GET', `/artifacts/${id}/versions/1`)).body.text).toBe('first');
  expect((await call(EDITOR, 'POST', `/artifacts/${id}/versions/1/restore`)).status).toBe(200);
  await until(() => a.get(key) === 'first');
  const versions = (await call(EDITOR, 'GET', `/artifacts/${id}/versions`)).body;
  expect(versions.map((v: { note: string }) => v.note)).toEqual(['Before restoring version 1', 'Baseline']);
});

test('older versions keep their marking, and restoring one raises the document', async () => {
  const id = await create('spreadsheet', 'Sheet', S);
  const a = await (await Client.open(ADMIN)).join(id);
  a.set(`${readSheet(a.doc).columns[0]}:${readSheet(a.doc).rows[0]}`, 'sensitive');
  await a.saved();
  await call(ADMIN, 'POST', `/artifacts/${id}/versions`, { note: 'Sensitive' });
  a.set(`${readSheet(a.doc).columns[0]}:${readSheet(a.doc).rows[0]}`, 'clean');
  await a.saved();
  await call(ADMIN, 'PATCH', `/objects/${id}`, { expectedRevision: 1, marking: U, note: 'Reviewed' });
  expect((await call(EDITOR, 'GET', `/artifacts/${id}/versions`)).body).toEqual([]);
  expect((await call(EDITOR, 'GET', `/artifacts/${id}/versions/1`)).status).toBe(404);
  const b = await (await Client.open(EDITOR)).join(id);
  await call(ADMIN, 'POST', `/artifacts/${id}/versions/1/restore`);
  await until(() => b.has('closed'));
  expect(JSON.stringify(readSheet(b.doc).cells.size ? [...readSheet(b.doc).cells] : [])).not.toContain('sensitive');
  expect((await call(ADMIN, 'GET', `/objects/${id}`)).body.marking).toEqual(S);
});

test('copies keep content but cannot lower its marking', async () => {
  const source = await create('spreadsheet', 'Source', S);
  const a = await (await Client.open(ADMIN)).join(source);
  a.set(`${readSheet(a.doc).columns[0]}:${readSheet(a.doc).rows[0]}`, 'copied text');
  await a.saved();
  const copy = { workspaceId: ws, type: 'spreadsheet', title: 'Copy', copyFrom: source };
  expect((await call(ADMIN, 'POST', '/artifacts', { ...copy, marking: U })).status).toBe(422);
  expect((await call(EDITOR, 'POST', '/artifacts', { ...copy, marking: U })).status).toBe(404);
  expect((await call(ADMIN, 'POST', '/artifacts', { ...copy, type: 'document', marking: S })).status).toBe(422);
  const made = await call(ADMIN, 'POST', '/artifacts', { ...copy, marking: S });
  expect(made.status).toBe(201);
  const found = (await call(ADMIN, 'GET', `/objects?workspaceId=${ws}&q=copied`)).body;
  expect(found.map((o: { title: string }) => o.title)).toContain('Copy');
});

test('a document exports with the values and markings the exporter may see', async () => {
  await create('mission', 'Hold the bridge', U, { statement: 'Hold <it> & wait' });
  await create('mission', 'Hidden mission', S, { statement: 'Classified statement' });
  await create('task', 'Dig in', U, { start: '2027-03-12T06:00:00Z' });
  const doc = (await call(ADMIN, 'POST', '/artifacts', { workspaceId: ws, type: 'document', title: 'Order/1', marking: U, template: 'opord' })).body.id;
  const exported = async (user: string) => {
    const r = await raw(user, 'GET', `/artifacts/${doc}/export?format=docx`);
    expect(r.statusCode).toBe(200);
    const files = unzipSync(new Uint8Array(r.rawPayload));
    const header = Object.keys(files).find((f) => /header\d*\.xml$/.test(f))!;
    return { name: decodeURIComponent(String(r.headers['content-disposition'])), text: strFromU8(files['word/document.xml']!), header: strFromU8(files[header]!) };
  };
  const low = await exported(EDITOR);
  expect(low.text).toContain('Hold &lt;it&gt; &amp; wait');
  expect(low.text).toContain('120600ZMAR27');
  expect(low.text).not.toContain('Classified statement');
  expect(low.header).toContain('UNCLASSIFIED');
  const high = await exported(ADMIN);
  expect(high.text).toContain('Classified statement');
  expect(high.header).toContain('SECRET');
  expect(high.name).toContain('SECRET - Order_1.docx');
  expect((await call(EDITOR, 'GET', `/artifacts/${doc}/export?format=xlsx`)).status).toBe(422);
  const log = (await call(ADMIN, 'GET', `/workspaces/${ws}/audit`)).body;
  expect(log[0]).toMatchObject({ action: 'artifact.exported', detail: { marking: { level: 'SECRET' } } });
});

test('a spreadsheet exports live formulas, and CSV text cannot run as a formula', async () => {
  const fuel = await create('resource', 'Fuel', U, { quantity: 40 });
  const id = await create('spreadsheet', 'Sheet');
  const a = await (await Client.open(ADMIN)).join(id);
  const s = readSheet(a.doc);
  const put = (c: number, r: number, v: string) => a.set(`${s.columns[c]}:${s.rows[r]}`, toStored(v, s));
  put(0, 0, '2');
  put(1, 0, '=A1*3');
  put(0, 1, "'=cmd()");
  put(1, 1, `=PLAN("${fuel}","quantity")`);
  put(0, 2, 'a,"b"');
  await a.saved();
  const xlsx = unzipSync(new Uint8Array((await raw(ADMIN, 'GET', `/artifacts/${id}/export?format=xlsx`)).rawPayload));
  const xml = strFromU8(xlsx['xl/worksheets/sheet1.xml']!);
  expect(xml).toContain('<f>A1*3</f><v>6</v>');
  expect(xml).toContain('<v>40</v>');
  expect(xml).not.toContain('PLAN');
  const csv = (await raw(ADMIN, 'GET', `/artifacts/${id}/export?format=csv`)).body;
  expect(csv).toBe('\ufeff2,6\r\n\'=cmd(),40\r\n"a,""b""",\r\n');
});

test('comments, decisions, mentions and resolving', async () => {
  const id = await create('task', 'Task');
  const path = `/objects/${id}/comments`;
  expect((await call(VIEWER, 'POST', path, { body: 'hi' })).status).toBe(403);
  const b = await Client.open(EDITOR);
  const thread = await call(ADMIN, 'POST', path, { body: 'Thoughts?', mentions: [ids[EDITOR], ids[OUTSIDER]] });
  expect(thread.status).toBe(201);
  await until(() => b.has('inbox'));
  const inbox = (await call(EDITOR, 'GET', '/inbox')).body;
  expect(inbox).toMatchObject([{ reason: 'mention', read: false, body: 'Thoughts?', object: { id } }]);
  await call(EDITOR, 'POST', '/inbox/read', { ids: [inbox[0].id] });
  expect((await call(EDITOR, 'GET', '/inbox')).body[0].read).toBe(true);
  expect((await call(OUTSIDER, 'GET', '/inbox')).body).toEqual([]);

  await call(EDITOR, 'POST', path, { body: 'Agreed', kind: 'decision', threadId: thread.body.id });
  expect((await call(ADMIN, 'GET', '/inbox')).body[0]).toMatchObject({ reason: 'reply', body: 'Agreed' });
  expect((await call(EDITOR, 'PUT', `/comments/${thread.body.id}/resolved`, { resolved: true })).status).toBe(200);
  const list = (await call(VIEWER, 'GET', path)).body;
  expect(list).toMatchObject([{ resolvedBy: EDITOR }, { kind: 'decision', threadId: thread.body.id }]);
  await call(EDITOR, 'PUT', `/comments/${thread.body.id}/resolved`, { resolved: false });
  expect((await call(VIEWER, 'GET', path)).body[0].resolvedAt).toBeNull();
});

test('comments stay hidden after the item they are on is downgraded', async () => {
  const id = await create('task', 'Task', S);
  await call(ADMIN, 'POST', `/objects/${id}/comments`, { body: 'Sensitive remark', mentions: [ids[EDITOR]] });
  await call(ADMIN, 'PATCH', `/objects/${id}`, { expectedRevision: 1, marking: U, note: 'Reviewed' });
  expect((await call(EDITOR, 'GET', `/objects/${id}/comments`)).body).toEqual([]);
  const inbox = JSON.stringify((await call(EDITOR, 'GET', '/inbox')).body);
  expect(inbox).not.toContain('Sensitive remark');
});

test('stopping the server keeps edits and records a version', async () => {
  const id = await create('spreadsheet', 'Sheet');
  const other = await buildApp({ db, auth: { mode: 'dev' } });
  await other.listen({ port: 0, host: '127.0.0.1' });
  const mainPort = port;
  port = (other.server.address() as AddressInfo).port;
  const ticket = (await other.inject({ method: 'POST', url: '/api/v1/live/ticket', headers: { 'x-dev-user': EDITOR } })).json().ticket;
  const c = new Client(ticket);
  port = mainPort;
  await until(() => c.socket.readyState === WebSocket.OPEN);
  await c.join(id);
  c.set('x:1', 'last words');
  await c.saved();
  await other.close();
  expect((await call(ADMIN, 'GET', `/artifacts/${id}/versions`)).body).toMatchObject([{ version: 1, authors: [EDITOR] }]);
  const again = await (await Client.open(ADMIN)).join(id);
  await until(() => again.get('x:1') === 'last words');
});

test('maps sync live, and export only what the exporter may see', async () => {
  const shape = { type: 'LineString', coordinates: [[-117, 34], [-116.9, 34.1]] };
  await create('control_measure', 'PL <RED>', U, { category: 'Phase line', shape });
  await create('unit', 'Hidden unit', S, { location: '11SNV4512' });
  await create('unit', 'No location', U);
  const id = await create('map', 'Overlay');
  const [a, b] = [await (await Client.open(ADMIN)).join(id), await (await Client.open(EDITOR)).join(id)];
  const layer = readMap(a.doc).layers[0]!.id;
  a.doc.transact(() => {
    mapParts(a.doc).features.set('f1', { layer, geometry: { type: 'Point', coordinates: [-117, 34] }, label: 'Bridge', color: '#c8102e' });
    const hidden = addLayer(a.doc, 'Hidden layer');
    mapParts(a.doc).layers.set(hidden, { name: 'Hidden layer', order: 5, hidden: true });
    mapParts(a.doc).features.set('f2', { layer: hidden, geometry: { type: 'Point', coordinates: [0, 0] }, label: 'Skip me', color: '#c8102e' });
  });
  await a.saved();
  await until(() => readMap(b.doc).features.size === 2);
  await until(async () => (await call(EDITOR, 'GET', `/objects?workspaceId=${ws}&q=bridge`)).body.length === 1);

  const names = async (user: string) => {
    const r = await raw(user, 'GET', `/artifacts/${id}/export?format=geojson`);
    const file = r.json();
    return { marking: file.marking, names: file.features.map((f: { properties: { name: string } }) => f.properties.name).sort() };
  };
  expect(await names(EDITOR)).toEqual({ marking: 'UNCLASSIFIED', names: ['Bridge', 'PL <RED>'] });
  expect(await names(ADMIN)).toEqual({ marking: 'SECRET', names: ['Bridge', 'Hidden unit', 'PL <RED>'] });
  const kml = (await raw(EDITOR, 'GET', `/artifacts/${id}/export?format=kml`)).body;
  expect(kml).toContain('<name>PL &lt;RED&gt;</name>');
  expect(kml).toContain('<coordinates>-117,34 -116.9,34.1</coordinates>');
  expect((await call(EDITOR, 'GET', `/artifacts/${id}/export?format=csv`)).status).toBe(422);
});

test('a course of action timeline links to its items and exports what the reader may see', async () => {
  const unit = await create('unit', 'Visible unit', U, { location: '11SNV4512' });
  const hidden = await create('unit', 'Secret unit', S, { location: '11SNV4512' });
  const id = await create('course_of_action', 'COA X');
  const a = await (await Client.open(ADMIN)).join(id);
  a.doc.transact(() => {
    const { steps, branches, settings } = coaParts(a.doc);
    settings.set('hHour', '2027-03-12T02:00:00Z');
    steps.set('s1', { line: BASE, object: unit, kind: 'move', start: 0, end: 60, route: [[-117, 34]], note: 'Cross the line of departure' });
    branches.set('b1', { name: 'Branch <A>', parent: BASE, at: 30, trigger: 'Ford blocked' });
    steps.set('s3', { line: 'b1', object: unit, kind: 'move', start: 30, end: 90, route: [[-116.9, 34]] });
  });
  await a.saved();
  // Someone who cannot see an item can still be sent its ID, but saving it does not link to it.
  const b = await (await Client.open(EDITOR)).join(id);
  await until(() => coaParts(b.doc).steps.size === 2);
  coaParts(b.doc).steps.set('s2', { line: BASE, object: hidden, kind: 'move', start: 0, end: 60, route: [[-117.1, 34]] });
  await b.saved();
  await until(async () => (await call(EDITOR, 'GET', `/objects/${unit}/relationships`)).body.some((r: { kind: string }) => r.kind === 'references'));
  expect((await call(ADMIN, 'GET', `/objects/${hidden}/relationships`)).body).toEqual([]);

  const csv = (await raw(EDITOR, 'GET', `/artifacts/${id}/export?format=csv`)).body;
  const rows = csv.trim().split('\r\n');
  expect(csv.startsWith('\ufeffUNCLASSIFIED\r\n')).toBe(true);
  expect(rows[2]).toBe('Base plan,,H+0:00,H+1:00,120200ZMAR27,120300ZMAR27,Visible unit,Move,11S NV 45500 12499,11S NT 00000 62155,Cross the line of departure');
  expect(rows[3]).toContain(',[not available to you],Move,11S MT 90765 62160,');
  expect(rows[4]).toMatch(/^Branch <A>,Ford blocked,H\+0:30,H\+1:30,.*,Visible unit,Move,/);
  expect((await raw(ADMIN, 'GET', `/artifacts/${id}/export?format=csv`)).body.split('\r\n')[0]).toBe('\ufeffSECRET');
  const kml = (await raw(EDITOR, 'GET', `/artifacts/${id}/export?format=kml`)).body;
  expect(kml).toContain('<Folder><name>Branch &lt;A&gt;</name>');
  expect(kml).toContain('<TimeSpan><begin>2027-03-12T02:30:00.000Z</begin><end>2027-03-12T03:30:00.000Z</end></TimeSpan>');
  expect((await call(EDITOR, 'GET', `/artifacts/${id}/export?format=docx`)).status).toBe(422);
  expect((await call(EDITOR, 'GET', `/objects?workspaceId=${ws}&q=departure`)).body.map((o: { id: string }) => o.id)).toEqual([id]);
});

test('a decision matrix exports its result and only the evidence the reader may see', async () => {
  const [one, two] = [await create('course_of_action', 'COA <1>'), await create('course_of_action', 'COA 2')];
  const secret = await create('risk', 'Secret risk', S);
  const id = await create('decision_matrix', 'Comparison');
  const a = await (await Client.open(ADMIN)).join(id);
  a.doc.transact(() => {
    addOption(a.doc, 'o1', one);
    addOption(a.doc, 'o2', two);
    const { scores, settings } = matrixParts(a.doc);
    for (const c of ['c1', 'c2', 'c3', 'c4']) {
      scores.set(scoreKey(c, 'o1'), { score: 4, reason: c === 'c1' ? 'Avoids the ford' : '', evidence: c === 'c1' ? [{ object: secret }, { object: two, at: 90 }] : [] });
      scores.set(scoreKey(c, 'o2'), { score: 2 });
    }
    settings.set('recommendation', 'o1');
    settings.set('rationale', 'Faster, with less risk at the crossing');
  });
  await a.saved();
  await until(async () => (await call(EDITOR, 'GET', `/objects/${one}/relationships`)).body.some((r: { kind: string }) => r.kind === 'references'));

  const text = async (user: string) => {
    const zip = unzipSync(new Uint8Array((await raw(user, 'GET', `/artifacts/${id}/export?format=docx`)).rawPayload));
    return strFromU8(zip['word/document.xml']!).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  };
  const editor = await text(EDITOR);
  expect(editor).toContain('COA &lt;1&gt; has the highest weighted total, 32 of a possible 40.');
  expect(editor).toContain('Evidence: [not available to you]; COA 2 at H+1:30');
  expect(editor).toContain('Faster, with less risk at the crossing');
  expect(await text(ADMIN)).toContain('Evidence: Secret risk');
  const header = (user: string) => raw(user, 'GET', `/artifacts/${id}/export?format=docx`).then((r) => strFromU8(unzipSync(new Uint8Array(r.rawPayload))['word/header1.xml'] ?? new Uint8Array()));
  expect(await header(EDITOR)).toContain('UNCLASSIFIED');
  expect(await header(ADMIN)).toContain('SECRET');

  const sheet = strFromU8(unzipSync(new Uint8Array((await raw(EDITOR, 'GET', `/artifacts/${id}/export?format=xlsx`)).rawPayload))['xl/worksheets/sheet1.xml']!);
  expect(sheet).toContain('<f>B2*C2+B3*C3+B4*C4+B5*C5</f><v>32</v>');
  expect(sheet).toContain('<f>ROUND(D6/(SUM(B2:B5)*5)*100, 1)</f><v>40</v>');
  expect((await call(EDITOR, 'GET', `/artifacts/${id}/export?format=csv`)).status).toBe(422);
});

test('shapes on plan items are validated and stay out of search', async () => {
  const shape = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const base = { workspaceId: ws, type: 'objective', title: 'OBJ', marking: U };
  expect((await call(ADMIN, 'POST', '/objects', { ...base, data: { shape } })).status).toBe(201);
  expect((await call(ADMIN, 'GET', `/objects?workspaceId=${ws}&q=polygon`)).body).toEqual([]);
  const open = { ...shape, coordinates: [[[0, 0], [1, 0], [1, 1]]] };
  const bad = await call(ADMIN, 'POST', '/objects', { ...base, data: { shape: open } });
  expect(bad.body.detail).toMatchObject([{ field: 'shape' }]);
  expect((await call(ADMIN, 'GET', '/map-settings')).body).toEqual({ tiles: null });
});
