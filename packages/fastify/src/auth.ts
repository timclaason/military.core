import { CSRF_HEADER, DEV_USER_HEADER } from '@military/api';
import { type Actor, type Db, type OpenSession, type SessionTimes, ApiError, audit, findSession, findUser, findUserById, userForIdentity } from '@military/core';
import type { Marking } from '@military/domain';
import type { FastifyRequest } from 'fastify';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { SESSION_COOKIE, cookie } from './cookies.ts';

export interface OidcConfig {
  mode: 'oidc';
  /** The identity provider. Its discovery document gives the other addresses. */
  issuer: string;
  clientId: string;
  /** One of these authenticates the app to the identity provider. */
  clientSecret?: string | undefined;
  /** A PKCS #8 PEM private key, for private_key_jwt. */
  clientPrivateKey?: string | undefined;
  /** The address people open the app at, such as https://plans.example.org. */
  publicUrl: string;
  /** The audience bearer tokens from API clients must carry. */
  audience: string;
  /** Overrides the key set in the discovery document, for bearer tokens. */
  jwksUri?: string | undefined;
  bootstrapAdmin?: string | undefined;
  /** The first administrator's access, since nobody else can grant it yet. */
  bootstrapAccess?: Marking | undefined;
  session: SessionTimes;
  /** Shown on the sign-in page, and accepted before signing in. */
  signInNotice?: string | undefined;
}
export type AuthConfig = { mode: 'dev' } | OidcConfig;

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** Plain HTTP is accepted only on this machine, for tests and local trials. */
export const isLoopback = (url: URL) => LOOPBACK.has(url.hostname);

const unauthenticated = (message = 'Sign-in required') => new ApiError(401, message);

export interface Authenticated {
  actor: Actor;
  /** Present when the request came with a session cookie. */
  session?: OpenSession | undefined;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Clearance and roles come from this database, not the token, and are read on every request.
 * Revoking them therefore takes effect immediately.
 */
export function createAuthenticator(db: Db, config: AuthConfig, jwksUri?: string): (request: FastifyRequest) => Promise<Authenticated> {
  if (config.mode === 'dev') {
    return async (request) => {
      const subject = request.headers[DEV_USER_HEADER];
      const user = typeof subject === 'string' ? await findUser(db, subject) : undefined;
      if (!user) throw unauthenticated();
      return { actor: user };
    };
  }
  const keys = createRemoteJWKSet(new URL(config.jwksUri ?? jwksUri!));
  const origin = new URL(config.publicUrl).origin;
  return async (request) => {
    const token = /^Bearer (.+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (token) return { actor: await bearer(request, token) };

    const secret = cookie(request.headers.cookie, SESSION_COOKIE);
    if (!secret) throw unauthenticated();
    // A cookie is sent with any request to this site, so changes must also prove they came from the app itself.
    if (!SAFE_METHODS.has(request.method) && (request.headers.origin !== origin || request.headers[CSRF_HEADER] !== '1')) {
      throw new ApiError(403, 'This request did not come from the app');
    }
    const { session, ended } = await findSession(db, secret);
    if (ended) {
      await db.tx((tx) => audit(tx, { actorId: ended.userId, action: 'session.ended', resourceType: 'user', resourceId: ended.userId, detail: { reason: ended.reason } }));
    }
    if (!session) throw unauthenticated('Your session has ended. Sign in again.');
    const actor = await findUserById(db, session.userId);
    if (!actor) throw unauthenticated();
    return { actor, session };
  };

  async function bearer(request: FastifyRequest, token: string): Promise<Actor> {
    const oidc = config as OidcConfig;
    const { payload } = await jwtVerify(token, keys, {
      issuer: oidc.issuer,
      audience: oidc.audience,
      requiredClaims: ['sub', 'exp'],
    }).catch((error: unknown) => {
      request.log.info({ err: error }, 'token rejected');
      throw unauthenticated();
    });
    const existing = await findUser(db, payload.sub!);
    if (existing) return existing;
    const { actor } = await userForIdentity(db, payload as { sub: string }, { subject: oidc.bootstrapAdmin, access: oidc.bootstrapAccess });
    if (!actor) throw unauthenticated();
    return actor;
  }
}
