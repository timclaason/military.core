/** Serves the built web app from the same address as the API, and sets the security headers for every response. */
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
};

/**
 * Only files found in the build when the server starts are served, by exact path, so a request can never reach
 * outside it. Built assets have content hashes in their names and are cached for good; the page itself is not.
 */
export async function serveWeb(app: FastifyInstance, root: string): Promise<void> {
  const files = new Map<string, { body: Buffer; type: string; immutable: boolean }>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const path = `/${relative(root, full).split(sep).join('/')}`;
    files.set(path, {
      body: await readFile(full),
      type: TYPES[extname(full)] ?? 'application/octet-stream',
      immutable: path.startsWith('/assets/'),
    });
  }
  const index = files.get('/index.html');
  if (!index) throw new Error(`No index.html in ${root}. Run npm run build first.`);
  for (const [path, file] of files) {
    app.get(path === '/index.html' ? '/' : path, { schema: { hide: true }, config: { rateLimit: false } }, async (_request, reply) =>
      reply
        .type(file.type)
        .header('cache-control', file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
        .send(file.body),
    );
  }
}

/**
 * Headers that limit what an injected script or a framing page could do. Scripts run only from this server; map
 * tiles may also come from the configured tile server.
 */
export function securityHeaders(app: FastifyInstance, tileUrl: string | undefined): void {
  const tiles = tileUrl ? ` ${new URL(tileUrl.replace(/[{}]/g, '')).origin}` : '';
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    // Editors and the map set styles on elements directly.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${tiles}`,
    `connect-src 'self'${tiles}`,
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  app.addHook('onSend', async (_request, reply) => {
    reply.header('content-security-policy', policy);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'same-origin');
    reply.header('cross-origin-opener-policy', 'same-origin');
  });
}
