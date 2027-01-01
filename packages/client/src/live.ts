/**
 * Live editing: one WebSocket carries every open document, spreadsheet, map, course of action and matrix, plus
 * change events. Content is a Yjs document; edits made while disconnected are sent on reconnection.
 * The protocol is described with FRAME in @military/api.
 */
import type { LiveTicket } from '@military/api';
import { type LiveEvent, API_PREFIX, FRAME } from '@military/api/protocol';
import { type Position, geometryProblem } from '@military/domain';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import * as Y from 'yjs';
import type { ApiClient } from './http.ts';

type Event = LiveEvent;
/** WebSocket.OPEN, which not every implementation exposes as a static. */
const OPEN = 1;

export interface LiveOptions {
  /** Gets the single-use ticket that opens the socket, with the client's credentials. */
  client: ApiClient;
  /** Where the server is. Defaults to the client's base URL, then the page's own address. */
  baseUrl?: string | undefined;
  /** A WebSocket implementation, for environments without a global one (such as `ws` in older Node). */
  WebSocket?: typeof WebSocket | undefined;
}

/** One open content item. `listeners` run whenever its content, status or saving progress changes. */
export class Channel {
  readonly id: string;
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  status: 'connecting' | 'open' | 'closed' = 'connecting';
  /** True once content has arrived, and stays true through reconnects. */
  ready = false;
  canEdit = false;
  sent = 0;
  stored = 0;
  editedOffline = false;
  readonly listeners = new Set<() => void>();
  constructor(id: string) {
    this.id = id;
  }
  get unsaved(): boolean {
    return this.editedOffline || this.sent > this.stored;
  }
  emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export class LiveClient {
  readonly #options: LiveOptions;
  readonly #channels = new Map<string, Channel>();
  readonly #listeners = new Set<(event: Event) => void>();
  #socket: WebSocket | undefined;
  #stopped = false;
  /** Lets a connection attempt notice that it has been superseded. */
  #attempt = 0;
  #failures = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;

  constructor(options: LiveOptions) {
    this.#options = options;
  }

  /** Connects, and keeps reconnecting until stopped. */
  start(): void {
    this.#stopped = false;
    void this.#connect();
  }
  /** Disconnects. Open content stays open, ready for start(); close it with close() to release it. */
  stop(): void {
    this.#stopped = true;
    this.#attempt += 1;
    clearTimeout(this.#retry);
    this.#socket?.close();
  }
  /** True while any open content has edits the server has not stored. Closing a browser tab then loses them. */
  get unsaved(): boolean {
    return [...this.#channels.values()].some((c) => c.unsaved);
  }

  #url(ticket: string): string {
    const base = this.#options.baseUrl || this.#options.client.baseUrl || globalThis.location?.origin;
    if (!base) throw new Error('LiveClient needs a baseUrl outside a browser');
    return `${base.replace(/^http/, 'ws')}${API_PREFIX}/live?ticket=${encodeURIComponent(ticket)}`;
  }

  async #connect(): Promise<void> {
    const attempt = (this.#attempt += 1);
    try {
      const { ticket } = await this.#options.client.request<LiveTicket>('POST', '/live/ticket');
      if (attempt !== this.#attempt) return;
      const Socket = this.#options.WebSocket ?? WebSocket;
      const socket = new Socket(this.#url(ticket));
      this.#socket = socket;
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        const reconnected = this.#failures > 0;
        this.#failures = 0;
        for (const channel of this.#channels.values()) this.#join(channel);
        // Events may have been missed while disconnected.
        if (reconnected) this.#emit({ t: 'changed', ids: [] }, { t: 'inbox' });
      };
      socket.onmessage = ({ data }) => {
        if (typeof data === 'string') this.#event(JSON.parse(data) as Event);
        else this.#frame(new Uint8Array(data as ArrayBuffer));
      };
      socket.onclose = () => {
        if (this.#socket !== socket) return;
        for (const c of this.#channels.values()) {
          if (c.status === 'closed') continue;
          c.editedOffline ||= c.sent > c.stored;
          c.sent = c.stored = 0;
          c.status = 'connecting';
          removeAwarenessStates(c.awareness, [...c.awareness.getStates().keys()].filter((k) => k !== c.doc.clientID), this);
          c.emit();
        }
        this.#later();
      };
    } catch {
      if (attempt === this.#attempt) this.#later();
    }
  }
  #later(): void {
    if (this.#stopped) return;
    this.#failures += 1;
    this.#retry = setTimeout(() => void this.#connect(), Math.min(15_000, 500 * 2 ** this.#failures) * (0.5 + Math.random() / 2));
  }

  /** Opens content for editing. Close it when done; until then it stays open across reconnections. */
  open(id: string): Channel {
    const channel = new Channel(id);
    this.#channels.set(id, channel);
    channel.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      if (channel.status === 'open') {
        channel.sent += 1;
        this.#send(FRAME.update, id, update);
      } else channel.editedOffline = true;
      channel.emit();
    });
    channel.awareness.on('update', (_: unknown, origin: unknown) => {
      if (origin !== this && channel.status === 'open') this.#sendPresence(channel);
    });
    if (this.#socket?.readyState === OPEN) this.#join(channel);
    return channel;
  }
  close(channel: Channel): void {
    if (this.#channels.get(channel.id) === channel) {
      this.#channels.delete(channel.id);
      this.#send(FRAME.leave, channel.id);
    }
    channel.awareness.destroy();
    channel.doc.destroy();
  }
  #join(channel: Channel): void {
    this.#send(FRAME.open, channel.id, Y.encodeStateVector(channel.doc));
  }
  #sendPresence(channel: Channel): void {
    this.#send(FRAME.cursor, channel.id, encodeAwarenessUpdate(channel.awareness, [channel.doc.clientID]));
  }
  #send(type: number, id: string, payload: Uint8Array = new Uint8Array()): void {
    if (this.#socket?.readyState !== OPEN) return;
    const data = new Uint8Array(37 + payload.length);
    data[0] = type;
    data.set(new TextEncoder().encode(id), 1);
    data.set(payload, 37);
    this.#socket.send(data);
  }

  #frame(data: Uint8Array): void {
    const channel = this.#channels.get(new TextDecoder().decode(data.subarray(1, 37)));
    if (!channel) return;
    const payload = data.slice(37);
    if (data[0] === FRAME.update) {
      Y.applyUpdate(channel.doc, payload, this);
      if (!channel.ready) {
        channel.ready = true;
        channel.emit();
      }
    } else if (data[0] === FRAME.cursor) {
      applyAwarenessUpdate(channel.awareness, payload, this);
    } else if (data[0] === FRAME.open) {
      channel.status = 'open';
      if (channel.canEdit) {
        // Sends anything the server is missing, such as edits made while offline.
        channel.sent += 1;
        this.#send(FRAME.update, channel.id, Y.encodeStateAsUpdate(channel.doc, payload));
      }
      channel.editedOffline = false;
      // Twice, so the clock passes the one the server used to clear this client when it left.
      for (let i = 0; i < 2; i += 1) channel.awareness.setLocalState(channel.awareness.getLocalState());
      channel.emit();
    }
  }
  #event(event: Event): void {
    if (event.t === 'joined' || event.t === 'closed' || event.t === 'saved') {
      const channel = this.#channels.get(event.id);
      if (!channel) return;
      if (event.t === 'joined') channel.canEdit = event.canEdit;
      else if (event.t === 'saved') channel.stored = event.count;
      else {
        channel.status = 'closed';
        channel.editedOffline = false;
        channel.sent = channel.stored = 0;
      }
      channel.emit();
    } else this.#emit(event);
  }
  #emit(...events: Event[]): void {
    for (const event of events) for (const listener of this.#listeners) listener(event);
  }
  /** Change and inbox events. Returns a function that unsubscribes. */
  subscribe(listener: (event: Event) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

export interface Collaborator {
  client: number;
  name: string;
  color: string;
  cell?: string;
  point?: [number, number];
}
/** The other people with the content open, as the server named them, and where they are in it. */
export function collaborators(channel: Channel): Collaborator[] {
  return [...channel.awareness.getStates()].flatMap(([client, state]) => {
    const { user, cell, point } = state as { user?: { name: string; color: string }; cell?: string; point?: unknown };
    const at = geometryProblem({ type: 'Point', coordinates: point }) ? undefined : (point as Position);
    return client === channel.doc.clientID || !user?.name ? [] : [{ client, ...user, ...(cell ? { cell } : {}), ...(at && { point: at }) }];
  });
}
