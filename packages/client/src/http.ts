import { API_PREFIX, CSRF_HEADER, DEV_USER_HEADER, type ErrorBody } from '@military/api/protocol';
import { type Method, type ResponseOf, type Route, type RouteInput, pathOf } from '@military/api/routes';
import type { FieldIssue } from '@military/domain';

/**
 * How requests prove who is asking.
 *
 * - `cookie`: the session cookie from browser sign-in; changes also carry the header the server wants from its own
 *   pages. The page must be served from the API's origin.
 * - `bearer`: an access token from the identity provider, for scripts and other services.
 * - `dev`: names the user, for a server running with AUTH_MODE=dev.
 */
export type Credentials =
  | { kind: 'cookie' }
  | { kind: 'bearer'; token: () => string | Promise<string> }
  | { kind: 'dev'; user: () => string | null | undefined };

export interface ClientOptions {
  /** The server's origin, such as https://plans.example.org. Leave out in a page served by the server itself. */
  baseUrl?: string | undefined;
  /** Defaults to the session cookie. A function is asked before each request, so the method can change. */
  credentials?: Credentials | (() => Credentials) | undefined;
  /** Called when the server says the person is no longer signed in, except with development sign-in. */
  onSignedOut?: (() => void) | undefined;
  fetch?: typeof fetch | undefined;
}

export type { Method };

/** The input argument of {@link ApiClient.call}: required when the route needs anything, optional otherwise. */
export type CallArgs<R extends Route> = object extends RouteInput<R> ? [input?: RouteInput<R>] : [input: RouteInput<R>];

export interface ApiClient {
  readonly baseUrl: string;
  /**
   * Sends a request to a route from the table in @military/api and returns its response, typed:
   * `client.call(routes.object, { params: { id } })`. Throws a {@link RequestError} when refused.
   */
  call<R extends Route>(route: R, ...input: CallArgs<R>): Promise<ResponseOf<R>>;
  /**
   * Sends a request to any path, for routes the table does not list, and returns the parsed JSON response. Paths are under /api/v1, such as `/objects`, except
   * those starting /auth/ or /dev/, which are served at the root. Throws a {@link RequestError} when refused.
   */
  request<T>(method: Method, path: string, body?: unknown): Promise<T>;
  /** Fetches a file, such as an export, with the name the server suggests. */
  download<R extends Route>(route: R, ...input: CallArgs<R>): Promise<{ blob: Blob; filename: string | undefined }>;
  download(path: string): Promise<{ blob: Blob; filename: string | undefined }>;
}

export class RequestError extends Error {
  readonly status: number;
  /** Problems with particular fields of the request. */
  readonly issues: FieldIssue[];
  /** Problems given as plain text, such as why a type change was refused. */
  readonly problems: string[];
  constructor(status: number, message: string, detail: unknown) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
    this.problems = Array.isArray(detail) ? detail.filter((d): d is string => typeof d === 'string') : [];
    this.issues = Array.isArray(detail) ? detail.filter((d): d is FieldIssue => typeof d?.field === 'string') : [];
  }
}

export function createClient(options: ClientOptions = {}): ApiClient {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
  const send = options.fetch ?? ((input, init) => fetch(input, init));
  const credentials = (): Credentials =>
    typeof options.credentials === 'function' ? options.credentials() : (options.credentials ?? { kind: 'cookie' });

  async function headers(method: Method, using: Credentials): Promise<Record<string, string>> {
    if (using.kind === 'dev') return { [DEV_USER_HEADER]: using.user() ?? '' };
    if (using.kind === 'bearer') return { authorization: `Bearer ${await using.token()}` };
    // Shows the server that a change comes from the app's own pages, not another site using the cookie.
    return method === 'GET' ? {} : { [CSRF_HEADER]: '1' };
  }
  const url = (path: string) => `${baseUrl}${/^\/(dev|auth)\//.test(path) ? path : `${API_PREFIX}${path}`}`;

  async function call(method: Method, path: string, body: unknown): Promise<Response> {
    const using = credentials();
    const response = await send(url(path), {
      method,
      headers: { ...(await headers(method, using)), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === 401 && using.kind !== 'dev') options.onSignedOut?.();
    return response;
  }
  const refused = async (response: Response, fallback: string) => {
    const payload = (await response.json().catch(() => null)) as ErrorBody | null;
    return new RequestError(response.status, payload?.error ?? fallback, payload?.detail);
  };

  async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
    const response = await call(method, path, body);
    if (!response.ok) throw await refused(response, 'The server could not be reached');
    return (await response.json().catch(() => null)) as T;
  }

  return {
    baseUrl,
    request,
    async call<R extends Route>(route: R, ...[input]: CallArgs<R>) {
      const given = (input ?? {}) as { params?: object; query?: object; body?: unknown };
      return request<ResponseOf<R>>(route.method, pathOf(route, given), given.body);
    },
    async download(target: Route | string, input?: unknown) {
      const path = typeof target === 'string' ? target : pathOf(target, (input ?? {}) as { params?: object; query?: object });
      const response = await call('GET', path, undefined);
      if (!response.ok) throw await refused(response, 'The file could not be downloaded');
      const name = /filename\*=UTF-8''(.+)$/.exec(response.headers.get('content-disposition') ?? '')?.[1];
      return { blob: await response.blob(), filename: name ? decodeURIComponent(name) : undefined };
    },
  };
}
