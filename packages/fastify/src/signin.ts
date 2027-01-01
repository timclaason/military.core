/**
 * Browser sign-in through the identity provider, with the OpenID Connect authorization code flow and PKCE.
 * The server keeps the session; the browser holds only a cookie its scripts cannot read.
 * See docs/sign-in-and-admin.md.
 */
import { CSRF_HEADER, routes } from '@military/api';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { importPKCS8 } from 'jose';
import * as client from 'openid-client';
import { z } from 'zod';
import { type OidcConfig, isLoopback } from './auth.ts';
import { type Db, type Live, ApiError, audit, endSession, hashOf, newSecret, startSession, userForIdentity } from '@military/core';
import { SESSION_COOKIE, SIGN_IN_COOKIE, cookie, setCookie } from './cookies.ts';
import { handle } from './routes.ts';

/** How long someone has to finish signing in at the identity provider. */
const ATTEMPT_MINUTES = 10;

export async function discover(config: OidcConfig): Promise<client.Configuration> {
  const issuer = new URL(config.issuer);
  const authentication = config.clientPrivateKey
    ? client.PrivateKeyJwt(await importPKCS8(config.clientPrivateKey, 'RS256'))
    : client.ClientSecretBasic(config.clientSecret!);
  return client.discovery(issuer, config.clientId, undefined, authentication, {
    // Only an identity provider on this machine, as in tests, may use plain HTTP.
    ...(issuer.protocol === 'http:' && isLoopback(issuer) ? { execute: [client.allowInsecureRequests] } : {}),
  });
}

/** Where to go after signing in. Only paths in the app are accepted, so sign-in cannot send people to another site. */
export function safeReturn(value: string | undefined, publicUrl: string): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  try {
    const base = new URL(publicUrl);
    const url = new URL(value, base);
    return url.origin === base.origin ? `${url.pathname}${url.search}${url.hash}` : '/';
  } catch {
    return '/';
  }
}

/** Requests that change something must come from the app's own pages. */
export function requireFromApp(request: FastifyRequest, publicUrl: string): void {
  if (request.headers.origin !== new URL(publicUrl).origin || request.headers[CSRF_HEADER] !== '1') {
    throw new ApiError(403, 'This request did not come from the app');
  }
}

export function registerSignIn(app: FastifyInstance, db: Db, live: Live, config: OidcConfig, oidc: client.Configuration): void {
  const redirectUri = `${config.publicUrl}/auth/callback`;
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store');

  const loginQuery = z.object({ returnTo: z.string().max(2000).optional(), accept: z.literal('1').optional() });
  app.get<{ Querystring: z.infer<typeof loginQuery> }>('/auth/login', { schema: { hide: true, querystring: loginQuery } }, async (request, reply) => {
    noStore(reply);
    if (config.signInNotice && request.query.accept !== '1') return reply.redirect('/?signin=notice');
    const attempt = newSecret();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const verifier = client.randomPKCECodeVerifier();
    await db.query(`delete from sign_in_attempts where created_at < now() - make_interval(mins => $1)`, [ATTEMPT_MINUTES]);
    await db.query(
      `insert into sign_in_attempts (id_hash, state, nonce, code_verifier, return_to, notice_accepted) values ($1, $2, $3, $4, $5, $6)`,
      [hashOf(attempt), state, nonce, verifier, safeReturn(request.query.returnTo, config.publicUrl), !!config.signInNotice],
    );
    const url = client.buildAuthorizationUrl(oidc, {
      redirect_uri: redirectUri,
      scope: 'openid profile email',
      state,
      nonce,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    });
    return reply.header('set-cookie', setCookie(SIGN_IN_COOKIE, attempt, ATTEMPT_MINUTES * 60)).redirect(url.href);
  });

  app.get('/auth/callback', { schema: { hide: true }, logLevel: 'warn' }, async (request, reply) => {
    noStore(reply);
    const cookies = [setCookie(SIGN_IN_COOKIE, '', 0)];
    const refuse = async (reason: string, userId: string | null = null) => {
      await db.tx((tx) => audit(tx, { actorId: userId, action: 'auth.refused', resourceType: 'user', resourceId: userId ?? 'unknown', detail: { reason } }));
      return reply.header('set-cookie', cookies).redirect(`/?signin=${reason === 'disabled' ? 'disabled' : 'failed'}`);
    };
    // The attempt is used once, and only by the browser that started it.
    const secret = cookie(request.headers.cookie, SIGN_IN_COOKIE);
    const { rows } = secret
      ? await db.query<{ state: string; nonce: string; code_verifier: string; return_to: string; notice_accepted: boolean }>(
          `delete from sign_in_attempts where id_hash = $1 and created_at > now() - make_interval(mins => $2) returning *`,
          [hashOf(secret), ATTEMPT_MINUTES],
        )
      : { rows: [] };
    const attempt = rows[0];
    if (!attempt) return refuse('no_attempt');
    let tokens: Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
    try {
      tokens = await client.authorizationCodeGrant(oidc, new URL(request.url, config.publicUrl), {
        pkceCodeVerifier: attempt.code_verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        idTokenExpected: true,
      });
    } catch (error) {
      request.log.info({ err: error }, 'sign-in refused');
      return refuse('token_rejected');
    }
    const claims = tokens.claims()!;
    const { actor, userId } = await userForIdentity(db, claims, { subject: config.bootstrapAdmin, access: config.bootstrapAccess });
    if (!actor) return refuse('disabled', userId);

    // A new session every time, so a session ID planted before sign-in is never used after it.
    const previous = cookie(request.headers.cookie, SESSION_COOKIE);
    if (previous) await endSession(db, hashOf(previous), 'signed_out');
    const session = await db.tx(async (tx) => {
      await tx.query('update users set previous_sign_in_at = last_sign_in_at, last_sign_in_at = now() where id = $1', [userId]);
      if (attempt.notice_accepted) {
        await audit(tx, { actorId: userId, action: 'auth.notice_accepted', resourceType: 'user', resourceId: userId });
      }
      await audit(tx, { actorId: userId, action: 'auth.signed_in', resourceType: 'user', resourceId: userId });
      return startSession(tx, userId, tokens.id_token, config.session);
    });
    cookies.push(setCookie(SESSION_COOKIE, session));
    return reply.header('set-cookie', cookies).redirect(attempt.return_to);
  });

  handle(app, routes.logout, async (request, reply) => {
    noStore(reply);
    requireFromApp(request, config.publicUrl);
    const signedOut = `${config.publicUrl}/?signin=signed_out`;
    let redirect = signedOut;
    const secret = cookie(request.headers.cookie, SESSION_COOKIE);
    const ended = secret ? await endSession(db, hashOf(secret), 'signed_out') : undefined;
    if (ended) {
      await db.tx((tx) => audit(tx, { actorId: ended.userId, action: 'auth.signed_out', resourceType: 'user', resourceId: ended.userId }));
      // Editing connections opened with this session close now rather than at the next check.
      void live.recheck();
      if (ended.idToken && oidc.serverMetadata().end_session_endpoint) {
        redirect = client.buildEndSessionUrl(oidc, { id_token_hint: ended.idToken, post_logout_redirect_uri: signedOut }).href;
      }
    }
    return reply.header('set-cookie', setCookie(SESSION_COOKIE, '', 0)).send({ redirect });
  });
}
