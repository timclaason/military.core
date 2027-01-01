/**
 * The military.core server: the API plugin, plus what a deployment adds around it — security headers, the built
 * web app, a health check and a JSON 404. To add the API to a server of your own, register `militaryApi` from
 * @military/fastify instead.
 */
import type { Ok, TileSource } from '@military/api';
import type { Db } from '@military/core';
import { type AuthConfig, militaryApi } from '@military/fastify';
import Fastify from 'fastify';
import { securityHeaders, serveWeb } from './web.ts';

export async function buildApp(options: {
  db: Db;
  auth: AuthConfig;
  logger?: boolean;
  rateLimitPerMinute?: number;
  tiles?: TileSource | undefined;
  /** The built web app, served from the same address so the session cookie reaches the API. */
  webRoot?: string | undefined;
}) {
  const { db } = options;
  const app = Fastify({ logger: options.logger ?? false });
  securityHeaders(app, options.tiles?.url);
  app.setNotFoundHandler((_request, reply) => reply.status(404).send({ error: 'Not found' }));

  await app.register(militaryApi, {
    db,
    auth: options.auth,
    tiles: options.tiles,
    rateLimit: { max: options.rateLimitPerMinute ?? 600 },
  });

  app.get('/healthz', { schema: { hide: true } }, async () => {
    await db.query('select 1');
    return { ok: true } satisfies Ok;
  });
  if (options.webRoot) await serveWeb(app, options.webRoot);
  return app;
}
