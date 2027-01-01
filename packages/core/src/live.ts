/**
 * Live editing and change events over one WebSocket per browser tab.
 *
 * Binary frames are [type: 1 byte][artifact ID: 36 ASCII bytes][payload]; text frames are JSON events.
 * The frame codes and event types are shared with clients in @military/api/protocol.
 *   OPEN   client: its Yjs state vector, which also joins; server: its own state vector
 *   UPDATE a Yjs update, in either direction
 *   CURSOR presence of collaborators (y-protocols awareness encoding)
 *   LEAVE  client only
 *
 * Rooms live in this process. Several servers can share a database without losing edits, but people
 * connected to different servers see each other's changes only when a room is reloaded.
 */
import { randomBytes } from 'node:crypto';
import { type LiveEvent, FRAME } from '@military/api';
import { type ArtifactKind, isArtifact, plainText, referencedIds } from '@military/content';
import type { Level } from '@military/domain';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';
import type { Actor } from './access.ts';
import { compactContent, loadContent, recordVersion, storeIndex } from './artifacts.ts';
import { findUserById } from './users.ts';
import { sessionOpen } from './sessions.ts';
import type { Db } from './db.ts';
import { ApiError } from './errors.ts';
import { getObject } from './objects.ts';

const MAX_BACKLOG = 32 * 1024 * 1024;
const TICKET_LIFETIME = 30_000;
const VERSION_INTERVAL = 10 * 60_000;

export function frame(type: number, id: string, payload: Uint8Array = new Uint8Array()): Buffer {
  return Buffer.concat([Buffer.from([type]), Buffer.from(id, 'latin1'), payload]);
}

interface Member {
  canEdit: boolean;
  received: number;
}
/**
 * The parts of a WebSocket the live rooms use. A socket from the `ws` package (as @fastify/websocket gives) fits;
 * so does anything else with these members.
 */
export interface LiveSocket {
  readonly readyState: number;
  readonly OPEN: number;
  /** Bytes queued but not yet sent; a connection that falls too far behind is dropped. */
  readonly bufferedAmount: number;
  send(data: Buffer | string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping(): void;
  on(event: 'message', listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): unknown;
  on(event: 'close' | 'pong', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

/** Where live rooms report problems. Pino, and so Fastify's logger, fits. */
export interface Logger {
  info(detail: object, message: string): void;
  warn(detail: object, message: string): void;
  error(detail: object, message?: string): void;
}

interface Connection {
  socket: LiveSocket;
  actor: Actor;
  rooms: Map<string, Member>;
  /** Frames are handled one at a time, in order. */
  queue: Promise<void>;
  alive: boolean;
  /** The browser session the connection was opened with, so it closes when the session ends. */
  session?: Buffer | undefined;
}
/** Who made a change: a connection, or an API request. */
interface Origin {
  actor: Actor;
}
interface Presence {
  owner: Connection;
  clock: number;
  state: string;
}

class Room {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly doc = new Y.Doc();
  readonly members = new Set<Connection>();
  readonly presence = new Map<number, Presence>();
  readonly contributors = new Set<string>();
  lastEditor: Actor | undefined;
  lastVersionAt = Date.now();
  pending: { update: Uint8Array; done: () => void }[] = [];
  writer: Promise<void> | undefined;
  indexTimer: NodeJS.Timeout | undefined;
  closeTimer: NodeJS.Timeout | undefined;
  constructor(id: string, kind: ArtifactKind) {
    this.id = id;
    this.kind = kind;
  }
}

const COLORS = ['#1f6f8b', '#8b3a62', '#6b7a1f', '#7a4b9d', '#a8551c', '#2f7d4f', '#a13d3d', '#4a5fa8'];
const colorFor = (id: string) => COLORS[Number.parseInt(id.slice(0, 6), 16) % COLORS.length]!;

export class Live {
  readonly #db: Db;
  readonly #log: Logger;
  readonly #tickets = new Map<string, { userId: string; expires: number; session?: Buffer | undefined }>();
  readonly #connections = new Set<Connection>();
  readonly #rooms = new Map<string, Promise<Room>>();
  readonly #timer: NodeJS.Timeout;
  #closing = false;
  /** Called after items change, with who changed them when known. Used to flag approvals that no longer match. */
  onChange: ((ids: string[], by: string | undefined) => Promise<void>) | undefined;

  constructor(db: Db, log: Logger) {
    this.#db = db;
    this.#log = log;
    this.#timer = setInterval(() => void this.#tick(), 5000);
    this.#timer.unref();
  }

  /** Browsers cannot send credentials when opening a WebSocket, so an authenticated request gets a one-time ticket. */
  issueTicket(actor: Actor, session?: Buffer): string {
    const now = Date.now();
    for (const [key, t] of this.#tickets) if (t.expires < now) this.#tickets.delete(key);
    const ticket = randomBytes(32).toString('base64url');
    this.#tickets.set(ticket, { userId: actor.id, expires: now + TICKET_LIFETIME, session });
    return ticket;
  }

  async connect(socket: LiveSocket, ticket: string): Promise<void> {
    const held = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    // Frames can arrive while the user is loaded, so listeners are attached before any await.
    const early: { data: Buffer; binary: boolean }[] = [];
    let connection: Connection | undefined;
    socket.on('error', (error) => this.#log.info({ err: error }, 'live connection error'));
    socket.on('message', (raw, binary) => {
      const data = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as Buffer);
      if (connection) this.#enqueue(connection, data, binary);
      else early.push({ data, binary });
    });
    socket.on('close', () => connection && this.#disconnect(connection));
    const actor = held && held.expires >= Date.now() ? await findUserById(this.#db, held.userId) : undefined;
    if (!actor || this.#closing) return socket.close(4401, 'Sign-in required');
    if (socket.readyState !== socket.OPEN) return;
    if (held!.session && !(await sessionOpen(this.#db, held!.session))) return socket.close(4401, 'Your session has ended');
    if (socket.readyState !== socket.OPEN) return;
    connection = { socket, actor, rooms: new Map(), queue: Promise.resolve(), alive: true, session: held!.session };
    const opened = connection;
    socket.on('pong', () => (opened.alive = true));
    this.#connections.add(connection);
    for (const f of early) this.#enqueue(connection, f.data, f.binary);
  }

  #enqueue(connection: Connection, data: Buffer, binary: boolean): void {
    connection.queue = connection.queue
      .then(() => this.#receive(connection, data, binary))
      .catch((error: unknown) => {
        this.#log.warn({ err: error }, 'closing live connection after a bad frame');
        connection.socket.close(1008, 'Bad frame');
      });
  }

  async #receive(connection: Connection, data: Buffer, binary: boolean): Promise<void> {
    if (!this.#connections.has(connection)) return;
    if (!binary || data.length < 37) throw new Error('Malformed frame');
    const id = data.toString('latin1', 1, 37);
    const payload = new Uint8Array(data.subarray(37));
    switch (data[0]) {
      case FRAME.open:
        return this.#join(connection, id, payload);
      case FRAME.leave:
        return this.#leave(connection, id);
    }
    const member = connection.rooms.get(id);
    if (!member) return;
    const room = await this.#rooms.get(id);
    if (!room) return;
    if (data[0] === FRAME.update) {
      if (!member.canEdit) return this.#event(connection, { t: 'joined', id, canEdit: false });
      member.received += 1;
      const count = member.received;
      Y.applyUpdate(room.doc, payload, connection);
      // Everything queued so far includes this update; one that changed nothing has nothing to wait for.
      void this.#persisted(room).then(() => {
        if (connection.rooms.get(id) === member) this.#event(connection, { t: 'saved', id, count });
      }, () => {});
    } else if (data[0] === FRAME.cursor) {
      this.#presence(room, connection, payload);
    } else throw new Error('Unknown frame type');
  }

  async #permission(actor: Actor, id: string): Promise<{ kind: ArtifactKind; canEdit: boolean } | undefined> {
    try {
      const object = await getObject(this.#db, actor, id);
      if (!isArtifact(object.type)) return undefined;
      const { rows } = await this.#db.query<{ role: string }>(
        'select role from memberships where workspace_id = $1 and user_id = $2',
        [object.workspaceId, actor.id],
      );
      return { kind: object.type, canEdit: rows[0]?.role === 'editor' || rows[0]?.role === 'admin' };
    } catch (error) {
      if (error instanceof ApiError) return undefined;
      throw error;
    }
  }

  async #join(connection: Connection, id: string, theirState: Uint8Array): Promise<void> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Malformed ID');
    const first = await this.#permission(connection.actor, id);
    if (!first) return this.#event(connection, { t: 'closed', id });
    const room = await this.#room(id, first.kind);
    // Loading takes time, and access may have been withdrawn meanwhile.
    const permission = await this.#permission(connection.actor, id);
    if (!permission) {
      this.#scheduleClose(room);
      return this.#event(connection, { t: 'closed', id });
    }
    if (!this.#connections.has(connection)) return this.#scheduleClose(room);
    room.members.add(connection);
    connection.rooms.set(id, { canEdit: permission.canEdit, received: 0 });
    this.#event(connection, { t: 'joined', id, canEdit: permission.canEdit });
    this.#send(connection, frame(FRAME.update, id, Y.encodeStateAsUpdate(room.doc, theirState)));
    this.#send(connection, frame(FRAME.open, id, Y.encodeStateVector(room.doc)));
    if (room.presence.size > 0) this.#send(connection, this.#presenceFrame(room, [...room.presence]));
  }

  #leave(connection: Connection, id: string): void {
    if (!connection.rooms.delete(id)) return;
    void this.#rooms.get(id)?.then((room) => {
      // They may have joined again already.
      if (connection.rooms.has(id)) return;
      room.members.delete(connection);
      const gone = [...room.presence].filter(([, p]) => p.owner === connection);
      for (const [client] of gone) room.presence.delete(client);
      if (gone.length > 0) {
        const cleared = gone.map(([client, p]): [number, Presence] => [client, { ...p, clock: p.clock + 1, state: 'null' }]);
        for (const other of room.members) this.#send(other, this.#presenceFrame(room, cleared));
      }
      this.#scheduleClose(room);
    });
  }

  #disconnect(connection: Connection): void {
    this.#connections.delete(connection);
    for (const id of [...connection.rooms.keys()]) this.#leave(connection, id);
  }

  /** Relays presence, but the name and color always come from the server, so nobody can pose as someone else. */
  #presence(room: Room, connection: Connection, payload: Uint8Array): void {
    const decoder = decoding.createDecoder(payload);
    const count = decoding.readVarUint(decoder);
    if (count > 10) throw new Error('Too much presence data');
    const accepted: [number, Presence][] = [];
    for (let i = 0; i < count; i += 1) {
      const client = decoding.readVarUint(decoder);
      const clock = decoding.readVarUint(decoder);
      const state = decoding.readVarString(decoder);
      if (state.length > 4000) throw new Error('Too much presence data');
      const current = room.presence.get(client);
      if (current && current.owner !== connection) continue;
      const value = JSON.parse(state) as object | null;
      const user = { name: connection.actor.displayName, color: colorFor(connection.actor.id) };
      const entry = { owner: connection, clock, state: JSON.stringify(value && { ...value, user }) };
      if (value) room.presence.set(client, entry);
      else room.presence.delete(client);
      accepted.push([client, entry]);
    }
    if (accepted.length === 0) return;
    for (const other of room.members) if (other !== connection) this.#send(other, this.#presenceFrame(room, accepted));
  }

  #presenceFrame(room: Room, entries: [number, Presence][]): Buffer {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, entries.length);
    for (const [client, p] of entries) {
      encoding.writeVarUint(encoder, client);
      encoding.writeVarUint(encoder, p.clock);
      encoding.writeVarString(encoder, p.state);
    }
    return frame(FRAME.cursor, room.id, encoding.toUint8Array(encoder));
  }

  #send(connection: Connection, data: Buffer | string): void {
    if (connection.socket.readyState !== connection.socket.OPEN) return;
    // A reader that cannot keep up is dropped; it reconnects and catches up in one step.
    if (connection.socket.bufferedAmount > MAX_BACKLOG) connection.socket.terminate();
    else connection.socket.send(data);
  }
  #event(connection: Connection, event: LiveEvent): void {
    this.#send(connection, JSON.stringify(event));
  }

  #room(id: string, kind: ArtifactKind): Promise<Room> {
    const existing = this.#rooms.get(id);
    if (existing) return existing;
    const loading = (async () => {
      const room = new Room(id, kind);
      for (const update of await loadContent(this.#db, id)) Y.applyUpdate(room.doc, update);
      room.doc.on('update', (update: Uint8Array, origin: Origin) => {
        room.lastEditor = origin.actor;
        room.contributors.add(origin.actor.id);
        for (const member of room.members) if (member !== origin) this.#send(member, frame(FRAME.update, id, update));
        room.pending.push({ update, done: () => {} });
        if (!room.writer) {
          room.writer = this.#write(room);
          // Failure is already logged, and only happens while shutting down.
          room.writer.catch(() => {});
        }
        room.indexTimer ??= setTimeout(() => void this.#index(room), 1000);
      });
      return room;
    })();
    this.#rooms.set(id, loading);
    loading.catch(() => this.#rooms.delete(id));
    return loading;
  }

  #persisted(room: Room): Promise<void> {
    const last = room.pending.at(-1);
    if (last) {
      return new Promise((resolve) => {
        const previous = last.done;
        last.done = () => {
          previous();
          resolve();
        };
      });
    }
    return room.writer ?? Promise.resolve();
  }

  async #write(room: Room): Promise<void> {
    // Let edits made in the same moment share one write.
    await Promise.resolve();
    while (room.pending.length > 0) {
      const batch = room.pending;
      room.pending = [];
      const merged = Y.mergeUpdates(batch.map((b) => b.update));
      for (let attempt = 1; ; attempt += 1) {
        try {
          await this.#db.query('insert into artifact_updates (object_id, data) values ($1, $2)', [room.id, Buffer.from(merged)]);
          break;
        } catch (error) {
          this.#log.error({ err: error, artifact: room.id }, 'could not save live edits; retrying');
          // During shutdown nobody has been told these edits were saved, and their browsers still hold them.
          if (this.#closing && attempt >= 3) {
            room.writer = undefined;
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      for (const b of batch) b.done();
    }
    room.writer = undefined;
  }

  /** Updates search text and "references" relationships from the current content. */
  async #index(room: Room): Promise<void> {
    clearTimeout(room.indexTimer);
    room.indexTimer = undefined;
    if (!room.lastEditor) return;
    try {
      const changed = await storeIndex(
        this.#db, room.lastEditor, room.id, plainText(room.kind, room.doc), referencedIds(room.kind, room.doc),
      );
      for (const target of changed) this.changed([room.id, target], room.lastEditor.id);
      // Content edits reach browsers directly, so only the change hook needs telling.
      if (changed.length === 0) this.#hook([room.id], room.lastEditor.id);
    } catch (error) {
      this.#log.error({ err: error, artifact: room.id }, 'could not index live content');
    }
  }

  #scheduleClose(room: Room): void {
    if (room.members.size > 0 || this.#closing) return;
    clearTimeout(room.closeTimer);
    room.closeTimer = setTimeout(() => void this.#finish(room), 3000);
  }

  async #finish(room: Room): Promise<void> {
    try {
      await room.writer;
      if (room.indexTimer) await this.#index(room);
      await this.#saveVersion(room);
      if (room.members.size > 0 || room.pending.length > 0) return;
      // Also drops deleted text, which the individual updates still contain.
      await compactContent(this.#db, room.id);
      if (room.members.size > 0 || room.pending.length > 0) return;
      this.#rooms.delete(room.id);
    } catch (error) {
      this.#log.error({ err: error, artifact: room.id }, 'could not close a live room');
      this.#scheduleClose(room);
    }
  }

  async #saveVersion(room: Room, note?: string): Promise<number | undefined> {
    if (room.contributors.size === 0 && !note) return undefined;
    const contributors = [...room.contributors];
    room.contributors.clear();
    room.lastVersionAt = Date.now();
    try {
      return await recordVersion(this.#db, room.id, Y.encodeStateAsUpdate(room.doc), contributors, note);
    } catch (error) {
      for (const c of contributors) room.contributors.add(c);
      throw error;
    }
  }

  /** Runs `work` on the live document, loading it if nobody has it open. */
  async withRoom<T>(id: string, kind: ArtifactKind, work: (doc: Y.Doc) => T): Promise<T> {
    const room = await this.#room(id, kind);
    try {
      return work(room.doc);
    } finally {
      this.#scheduleClose(room);
    }
  }

  /** Applies an edit on behalf of an API request and waits until it is stored and indexed. */
  async edit(actor: Actor, id: string, kind: ArtifactKind, work: (doc: Y.Doc) => void): Promise<void> {
    const room = await this.#room(id, kind);
    room.doc.transact(() => work(room.doc), { actor } satisfies Origin);
    await this.#persisted(room);
    // Indexed now rather than after the usual pause, so the caller's next read shows the new references.
    await this.#index(room);
    this.#scheduleClose(room);
  }

  /** Returns the number of the version saved. */
  async saveVersion(actor: Actor, id: string, kind: ArtifactKind, note: string): Promise<number> {
    const room = await this.#room(id, kind);
    if (room.contributors.size === 0) room.contributors.add(actor.id);
    const version = await this.#saveVersion(room, note);
    this.#scheduleClose(room);
    return version!;
  }

  /** Tells people that items changed. Only those who could see every item, before or after, hear about it. */
  changed(ids: string[], by?: string): void {
    void this.#announce(ids).catch((error: unknown) => this.#log.error({ err: error }, 'could not announce a change'));
    this.#hook(ids, by);
  }

  #hook(ids: string[], by: string | undefined): void {
    if (!this.onChange || this.#closing) return;
    void this.onChange(ids, by).catch((error: unknown) => this.#log.error({ err: error }, 'could not check approvals after a change'));
  }

  async #announce(ids: string[]): Promise<void> {
    if (this.#connections.size === 0) return;
    await this.recheck(ids);
    const { rows } = await this.#db.query<{ id: string; workspace_id: string; level: Level; caveats: string[] }>(
      `select o.id, o.workspace_id, r.level, r.caveats from objects o
       join object_revisions r on r.object_id = o.id and r.revision >= o.revision - 1
       where o.id = any($1::uuid[])`,
      [ids],
    );
    const members = await this.#db.query<{ workspace_id: string; user_id: string }>(
      'select workspace_id, user_id from memberships where workspace_id = any($1::uuid[])',
      [[...new Set(rows.map((r) => r.workspace_id))]],
    );
    const belongs = new Set(members.rows.map((m) => `${m.workspace_id} ${m.user_id}`));
    for (const connection of this.#connections) {
      const sees = ids.every((id) =>
        rows.some((r) => r.id === id && belongs.has(`${r.workspace_id} ${connection.actor.id}`) && this.#db.vocabulary.canAccess(connection.actor, r)),
      );
      if (sees) this.#event(connection, { t: 'changed', ids });
    }
  }

  /** Tells people about a new notification, unless they cannot see the item it concerns. */
  notify(userIds: string[], objectId: string): void {
    for (const c of this.#connections) {
      if (!userIds.includes(c.actor.id)) continue;
      getObject(this.#db, c.actor, objectId).then(
        () => this.#event(c, { t: 'inbox' }),
        (error: unknown) => {
          if (!(error instanceof ApiError)) this.#log.error({ err: error }, 'could not notify');
        },
      );
    }
  }

  /** Applies current permissions to open connections. With `ids`, checks only those artifacts. */
  async recheck(ids?: string[]): Promise<void> {
    await Promise.all(
      [...this.#connections].map(async (connection) => {
        const open = [...connection.rooms.keys()].filter((id) => !ids || ids.includes(id));
        if (ids && open.length === 0) return;
        const actor = await findUserById(this.#db, connection.actor.id);
        if (!actor) return connection.socket.close(4401, 'Sign-in required');
        if (connection.session && !(await sessionOpen(this.#db, connection.session))) return connection.socket.close(4401, 'Your session has ended');
        connection.actor = actor;
        for (const id of open) {
          const permission = await this.#permission(actor, id);
          const member = connection.rooms.get(id);
          if (!member) continue;
          if (!permission) {
            this.#leave(connection, id);
            this.#event(connection, { t: 'closed', id });
          } else if (permission.canEdit !== member.canEdit) {
            member.canEdit = permission.canEdit;
            this.#event(connection, { t: 'joined', id, canEdit: permission.canEdit });
          }
        }
      }),
    );
  }

  async #tick(): Promise<void> {
    try {
      for (const c of this.#connections) {
        if (!c.alive) c.socket.terminate();
        c.alive = false;
        c.socket.ping();
      }
      // Catches permission changes made outside this process.
      await this.recheck();
      for (const loading of this.#rooms.values()) {
        const room = await loading;
        if (Date.now() - room.lastVersionAt > VERSION_INTERVAL) await this.#saveVersion(room);
      }
    } catch (error) {
      this.#log.error({ err: error }, 'live housekeeping failed');
    }
  }

  async close(): Promise<void> {
    this.#closing = true;
    clearInterval(this.#timer);
    for (const c of this.#connections) c.socket.close(1001, 'Server is stopping');
    const rooms = await Promise.allSettled(this.#rooms.values());
    await Promise.all(
      rooms.map(async (r) => {
        if (r.status === 'rejected') return;
        clearTimeout(r.value.closeTimer);
        await this.#finish(r.value);
      }),
    );
  }
}
