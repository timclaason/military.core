/** Reads the server's settings from environment variables. See .env.example. */
import { readFileSync } from 'node:fs';
import { type TileSource } from '@military/api';
import { type Level, type Marking, CAVEAT_NAME, LEVELS } from '@military/domain';
import { type AuthConfig, isLoopback } from '@military/fastify';

function positive(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
  return n;
}

export function authConfigFromEnv(env: NodeJS.ProcessEnv): AuthConfig {
  if (env.AUTH_MODE === 'dev') {
    if (env.NODE_ENV === 'production') throw new Error('AUTH_MODE=dev is not allowed when NODE_ENV=production');
    return { mode: 'dev' };
  }
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, PUBLIC_URL: publicUrl } = env;
  if (!issuer || !clientId || !publicUrl) {
    throw new Error('Set OIDC_ISSUER, OIDC_CLIENT_ID and PUBLIC_URL (or AUTH_MODE=dev for local development)');
  }
  const clientPrivateKey = env.OIDC_CLIENT_PRIVATE_KEY_FILE ? readFileSync(env.OIDC_CLIENT_PRIVATE_KEY_FILE, 'utf8') : undefined;
  if (!env.OIDC_CLIENT_SECRET && !clientPrivateKey) throw new Error('Set OIDC_CLIENT_SECRET or OIDC_CLIENT_PRIVATE_KEY_FILE');
  for (const [name, value] of [['PUBLIC_URL', publicUrl], ['OIDC_ISSUER', issuer]] as const) {
    const url = new URL(value);
    if (url.protocol !== 'https:' && !isLoopback(url)) throw new Error(`${name} must use https`);
  }
  const notice = env.SIGN_IN_NOTICE_FILE ? readFileSync(env.SIGN_IN_NOTICE_FILE, 'utf8') : env.SIGN_IN_NOTICE;
  return {
    mode: 'oidc',
    issuer,
    clientId,
    clientSecret: env.OIDC_CLIENT_SECRET || undefined,
    clientPrivateKey,
    publicUrl: publicUrl.replace(/\/+$/, ''),
    audience: env.OIDC_AUDIENCE || clientId,
    jwksUri: env.OIDC_JWKS_URI || undefined,
    bootstrapAdmin: env.BOOTSTRAP_ADMIN_SUBJECT || undefined,
    bootstrapAccess: env.BOOTSTRAP_ADMIN_ACCESS ? parseMarking(env.BOOTSTRAP_ADMIN_ACCESS, 'BOOTSTRAP_ADMIN_ACCESS') : undefined,
    session: {
      idleMinutes: positive(env.SESSION_IDLE_MINUTES, 15, 'SESSION_IDLE_MINUTES'),
      maxHours: positive(env.SESSION_MAX_HOURS, 12, 'SESSION_MAX_HOURS'),
    },
    signInNotice: notice?.trim() || undefined,
  };
}

/** Reads a marking written as LEVEL//CAVEAT//CAVEAT, such as SECRET//NOFORN. */
export function parseMarking(text: string, name: string): Marking {
  const [level, ...caveats] = text.split('//').map((part) => part.trim());
  if (!LEVELS.includes(level as Level)) throw new Error(`${name} must start with one of ${LEVELS.join(', ')}`);
  for (const c of caveats) if (!CAVEAT_NAME.test(c)) throw new Error(`${name} has a caveat that is not valid: ${c}`);
  return { level: level as Level, caveats };
}

export function tilesFromEnv(env: NodeJS.ProcessEnv): TileSource | undefined {
  const url = env.MAP_TILES_URL;
  if (!url) return undefined;
  if (!['{z}', '{x}', '{y}'].every((part) => url.includes(part))) throw new Error('MAP_TILES_URL must contain {z}, {x} and {y}');
  return { url, attribution: env.MAP_TILES_ATTRIBUTION ?? '', maxZoom: Number(env.MAP_TILES_MAX_ZOOM ?? 18) };
}
