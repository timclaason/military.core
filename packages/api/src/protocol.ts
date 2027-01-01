/** Every API route is under this path. */
export const API_PREFIX = '/api/v1';

/**
 * Requests that change something with the session cookie must come from the app's own origin and carry this
 * header set to `1`. Another site cannot add it without the browser asking the server first.
 */
export const CSRF_HEADER = 'x-military-csrf';
/** Names the user in development sign-in (AUTH_MODE=dev). Ignored with single sign-on. */
export const DEV_USER_HEADER = 'x-dev-user';

/** The body of every error response. */
export interface ErrorBody {
  error: string;
  /** Field problems as `{ field, message }`, or plain-text problems such as why a type change was refused. */
  detail?: unknown;
}

export const EXPORT_FORMATS = ['docx', 'xlsx', 'csv', 'geojson', 'kml'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * Live editing runs over one WebSocket at `${API_PREFIX}/live?ticket=…`, with a ticket from `POST /live/ticket`.
 * Each binary frame is one type byte, a 36-character content ID, then the payload:
 *
 * - `open`: the client's Yjs state vector; the server answers with an `update` holding what the client lacks,
 *   then its own state vector in an `open`, so the client can send what the server lacks.
 * - `update`: a Yjs update.
 * - `cursor`: a y-protocols awareness update.
 * - `leave`: the client closes the content.
 *
 * Text frames carry a {@link LiveEvent} as JSON.
 */
export const FRAME = { open: 0, update: 1, cursor: 2, leave: 3 } as const;
export type FrameType = (typeof FRAME)[keyof typeof FRAME];
/** The largest frame the server accepts, in bytes. */
export const MAX_FRAME = 5 * 1024 * 1024;

/** Events the server sends as JSON text frames on the live socket. */
export type LiveEvent =
  /** The content is open; a viewer gets no edits accepted. */
  | { t: 'joined'; id: string; canEdit: boolean }
  /** The content was closed for this connection, for example because access was lost. */
  | { t: 'closed'; id: string }
  /** The server has stored this many of the connection's updates to the content. */
  | { t: 'saved'; id: string; count: number }
  /** Plan items changed; reload anything that shows them. */
  | { t: 'changed'; ids: string[] }
  /** The reader's inbox changed. */
  | { t: 'inbox' };
