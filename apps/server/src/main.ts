import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { buildApp } from './app.ts';
import { connect, migrate } from '@military/core';
import { authConfigFromEnv, rateLimitFromEnv, tilesFromEnv, vocabularyFromEnv } from './config.ts';

const env = process.env;
const vocabulary = vocabularyFromEnv(env);
const auth = authConfigFromEnv(env, vocabulary);
const directory = env.DATA_DIR ?? new URL('../../../.data/pg', import.meta.url).pathname;
if (!env.DATABASE_URL) {
  if (auth.mode !== 'dev') throw new Error('Set DATABASE_URL (the embedded database is for local development only)');
  await mkdir(directory, { recursive: true });
}

const db = await connect({ url: env.DATABASE_URL, directory, vocabulary });
await migrate(db);
const tiles = tilesFromEnv(env);
// With single sign-on the server also serves the web app, so the session cookie reaches the API. In development,
// Vite serves it instead.
const builtWeb = new URL('../../web/dist', import.meta.url).pathname;
const webRoot = env.WEB_DIR ?? (auth.mode === 'oidc' && existsSync(builtWeb) ? builtWeb : undefined);
if (auth.mode === 'oidc' && !webRoot) throw new Error('Build the web app first (npm run build), or set WEB_DIR');
const app = await buildApp({ db, auth, logger: true, tiles, webRoot, rateLimitPerMinute: rateLimitFromEnv(env) });
// Development sign-in trusts a header, so it must never be reachable from the network.
const host = auth.mode === 'dev' ? '127.0.0.1' : (env.HOST ?? '127.0.0.1');
await app.listen({ port: Number(env.PORT ?? 3000), host });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}
