import { type FileResponse, type ResponseOf, type Route, type RouteRequest, API_PREFIX, bodies, params, queries } from '@military/api';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** Served at the root rather than under API_PREFIX, and left out of the OpenAPI document. */
const atRoot = (route: Route) => /^\/(auth|dev)\//.test(route.path);

/**
 * What a handler may return for a response: the response itself, with dates where it has strings (they are sent as
 * ISO 8601). A handler may also send the reply itself and return it, and must for a file.
 */
export type Served<T> = T extends string
  ? string | Date
  : T extends readonly (infer U)[]
    ? Served<U>[]
    : T extends object
      ? { [K in keyof T]: Served<T[K]> }
      : T;
type Handled<R extends Route> = FastifyReply | (ResponseOf<R> extends FileResponse ? never : Served<ResponseOf<R>>);

/**
 * Registers a route from the table in @military/api: its method, path, request schemas, status, description and
 * operation ID come from the table, and the handler gets the validated request typed. Give an instance registered
 * with a prefix for API routes (the client expects API_PREFIX), or the root instance for /auth/ and /dev/ routes.
 */
export function handle<R extends Route>(
  app: FastifyInstance,
  route: R,
  handler: (request: FastifyRequest<RouteRequest<R>>, reply: FastifyReply) => Handled<R> | Promise<Handled<R>>,
): void {
  const root = atRoot(route);
  if (root !== !app.prefix) throw new Error(`Register ${route.name} ${root ? 'at the root' : `under a prefix such as ${API_PREFIX}`}`);
  app.route<RouteRequest<R>>({
    method: route.method,
    url: route.path,
    schema: {
      operationId: route.name,
      ...(root && { hide: true }),
      ...(route.description && { description: route.description }),
      ...(route.params && { params: params[route.params] }),
      ...(route.query && { querystring: queries[route.query] }),
      ...(route.body && { body: bodies[route.body] }),
    },
    handler: async (request, reply) => {
      if (route.status !== 200) reply.status(route.status);
      return handler(request, reply);
    },
  });
}
