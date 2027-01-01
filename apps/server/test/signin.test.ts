import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { exportJWK, exportPKCS8, generateKeyPair } from 'jose';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import type { OidcConfig } from '@military/fastify';
import { authConfigFromEnv } from '../src/config.ts';
import { type Db, connect, migrate } from '@military/core';
import { type Idp, startIdp } from './idp.ts';

const run = randomUUID().slice(0, 8);
const [BOSS, ANA, BEN] = ['boss', 'ana', 'ben'].map((n) => `${n}-${run}`) as [string, string, string];
const PUBLIC = 'http://127.0.0.1:3999';
const BOOT = `BOOT ${run.toUpperCase()}`;
const ORIGIN = { origin: PUBLIC, 'x-military-csrf': '1' };
const CLIENT = 'military-core';
let db: Db;
let idp: Idp;
const apps: FastifyInstance[] = [];

beforeAll(async () => {
  db = await connect({ url: process.env.TEST_DATABASE_URL });
  await migrate(db);
  idp = await startIdp({
    users: [{ sub: BOSS, name: 'The Boss' }, { sub: ANA, name: 'Ana Analyst', email: 'ana@example.test' }, { sub: BEN, name: 'Ben' }],
    clientId: CLIENT,
    clientSecret: 'secret value',
  });
});
afterAll(async () => {
  for (const a of apps) await a.close();
  await idp.close();
  await db.close();
});

async function oidcApp(overrides: Partial<OidcConfig> = {}) {
  const app = await buildApp({
    db,
    rateLimitPerMinute: 100_000,
    auth: {
      mode: 'oidc', issuer: idp.issuer, clientId: CLIENT, clientSecret: 'secret value', publicUrl: PUBLIC, audience: CLIENT,
      bootstrapAdmin: BOSS, bootstrapAccess: { level: 'SECRET', caveats: [BOOT] }, session: { idleMinutes: 15, maxHours: 12 }, ...overrides,
    },
  });
  apps.push(app);
  return app;
}

const cookiesOf = (setCookie: string | string[] | undefined) =>
  Object.fromEntries([setCookie ?? []].flat().map((c) => c.split(';')[0]!.split('=') as [string, string]));

/** Signs in through the identity provider, as a browser would. Returns where the app sent them and the cookie. */
async function signIn(app: FastifyInstance, sub: string, query = '', change?: (callback: URL) => void) {
  const login = await app.inject(`/auth/login${query}`);
  expect(login.statusCode).toBe(302);
  const attempt = cookiesOf(login.headers['set-cookie'])['__Host-military-signin'];
  const at = await fetch(`${login.headers.location}&login_hint=${sub}`, { redirect: 'manual' });
  const callback = new URL(at.headers.get('location')!);
  expect(callback.origin + callback.pathname).toBe(`${PUBLIC}/auth/callback`);
  change?.(callback);
  const back = await app.inject({ url: callback.pathname + callback.search, headers: attempt ? { cookie: `__Host-military-signin=${attempt}` } : {} });
  const session = cookiesOf(back.headers['set-cookie'])['__Host-military-session'];
  return { location: back.headers.location as string, cookie: session ? `__Host-military-session=${session}` : '', attempt, callback };
}
const me = (app: FastifyInstance, cookie: string) => app.inject({ url: '/api/v1/me', headers: { cookie } });
const auditFor = async (sub: string) =>
  (await db.query<{ action: string; detail: string }>(
    `select a.action, a.detail from audit_events a join users u on a.resource_id = u.id::text where u.subject = $1 order by a.id`,
    [sub],
  )).rows.map((r) => ({ action: r.action, detail: JSON.parse(r.detail) as Record<string, unknown> | null }));

test('signing in creates a session, and a new person starts with no access', async () => {
  const app = await oidcApp();
  expect((await app.inject('/auth/config')).json()).toEqual({ mode: 'oidc', notice: null });
  const first = await signIn(app, ANA, `?returnTo=${encodeURIComponent('/#/ws/plans')}`);
  expect(first.location).toBe('/#/ws/plans');
  expect(first.cookie).toMatch(/^__Host-military-session=/);
  expect((await me(app, first.cookie)).json()).toMatchObject({ displayName: 'Ana Analyst', level: 'UNCLASSIFIED', caveats: [], isSystemAdmin: false });
  expect((await app.inject({ url: '/api/v1/workspaces', headers: { cookie: first.cookie } })).json()).toEqual([]);
  const session = (await app.inject({ url: '/api/v1/session', headers: { cookie: first.cookie } })).json();
  expect(session).toMatchObject({ idleMinutes: 15, previousSignInAt: null });
  expect(new Date(session.expiresAt).getTime()).toBeGreaterThan(new Date(session.idleExpiresAt).getTime());

  // The next sign-in shows when the last one was, and starts a new session.
  const second = await signIn(app, ANA);
  expect(second.cookie).not.toBe(first.cookie);
  expect((await app.inject({ url: '/api/v1/session', headers: { cookie: second.cookie } })).json().previousSignInAt).not.toBeNull();
  expect((await auditFor(ANA)).filter((a) => a.action === 'auth.signed_in')).toHaveLength(2);
  // The session cookie cannot be read by scripts or sent over plain connections.
  const login = await app.inject('/auth/login');
  expect(login.headers['set-cookie']).toMatch(/HttpOnly; Secure; SameSite=Lax/);
  expect(login.headers['cache-control']).toBe('no-store');
});

test('a sign-in is refused unless it is the one this browser started, with a token meant for this app', async () => {
  const app = await oidcApp();
  const refused = (r: { location: string; cookie: string }) => {
    expect(r.location).toBe('/?signin=failed');
    expect(r.cookie).toBe('');
  };
  // Without the browser's attempt cookie, as when someone is tricked into following another person's sign-in link.
  const login = await app.inject('/auth/login');
  const at = await fetch(`${login.headers.location}&login_hint=${BEN}`, { redirect: 'manual' });
  const callback = new URL(at.headers.get('location')!);
  const stranger = await app.inject(callback.pathname + callback.search);
  refused({ location: stranger.headers.location as string, cookie: cookiesOf(stranger.headers['set-cookie'])['__Host-military-session'] ?? '' });
  // A changed state, and an attempt used twice.
  refused(await signIn(app, BEN, '', (u) => u.searchParams.set('state', 'forged')));
  const used = await signIn(app, BEN);
  expect(used.cookie).not.toBe('');
  const replay = await app.inject({ url: used.callback.pathname + used.callback.search, headers: { cookie: `__Host-military-signin=${used.attempt}` } });
  expect(replay.headers.location).toBe('/?signin=failed');
  // ID tokens that were replayed, meant for another app, expired, or from another issuer.
  for (const change of [{ nonce: 'other' }, { audience: 'other-app' }, { expired: true }, { issuer: 'https://idp.example' }]) {
    Object.assign(idp.tamper, change);
    try {
      refused(await signIn(app, BEN));
    } finally {
      for (const key of Object.keys(change)) delete idp.tamper[key as keyof typeof idp.tamper];
    }
  }
  expect((await auditFor(BEN)).filter((a) => a.action === 'auth.signed_in')).toHaveLength(1);
});

test('changes must come from the app; bearer tokens from API clients still work', async () => {
  const app = await oidcApp();
  const { cookie } = await signIn(app, ANA);
  const activity = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/v1/session/activity', headers: { cookie, ...headers } });
  expect((await activity({})).statusCode).toBe(403);
  expect((await activity({ origin: 'https://evil.example', 'x-military-csrf': '1' })).statusCode).toBe(403);
  expect((await activity({ origin: PUBLIC })).statusCode).toBe(403);
  expect((await activity(ORIGIN)).statusCode).toBe(200);

  const bearer = async (token: string) => app.inject({ url: '/api/v1/me', headers: { authorization: `Bearer ${token}` } });
  expect((await bearer(await idp.token(ANA, CLIENT))).json()).toMatchObject({ displayName: 'Ana Analyst' });
  expect((await bearer(await idp.token(ANA, 'other'))).statusCode).toBe(401);
  expect((await bearer(await idp.token(ANA, CLIENT, '-5m'))).statusCode).toBe(401);
  // The development header does nothing in this mode.
  expect((await app.inject({ url: '/api/v1/me', headers: { 'x-dev-user': ANA } })).statusCode).toBe(401);
  expect((await app.inject('/dev/users')).statusCode).toBe(404);
  // Every response limits what scripts and other sites can do with the page.
  const headers = (await app.inject('/auth/config')).headers;
  expect(headers['content-security-policy']).toContain("script-src 'self'");
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-frame-options']).toBe('DENY');
});

test('sessions end after a pause and at their limit; activity keeps them open', async () => {
  const idle = await oidcApp({ session: { idleMinutes: 1.5 / 60, maxHours: 12 } });
  const kept = await signIn(idle, ANA);
  await new Promise((r) => setTimeout(r, 900));
  expect((await idle.inject({ method: 'POST', url: '/api/v1/session/activity', headers: { cookie: kept.cookie, ...ORIGIN } })).statusCode).toBe(200);
  await new Promise((r) => setTimeout(r, 900));
  // Reading does not count as activity, so a page refreshing itself cannot keep a session open.
  expect((await me(idle, kept.cookie)).statusCode).toBe(200);
  await new Promise((r) => setTimeout(r, 900));
  const ended = await me(idle, kept.cookie);
  expect(ended.statusCode).toBe(401);
  expect(ended.json().error).toBe('Your session has ended. Sign in again.');

  const capped = await oidcApp({ session: { idleMinutes: 15, maxHours: 1 / 3600 } });
  const short = await signIn(capped, ANA);
  await new Promise((r) => setTimeout(r, 1200));
  expect((await me(capped, short.cookie)).statusCode).toBe(401);
  const reasons = (await auditFor(ANA)).filter((a) => a.action === 'session.ended').map((a) => a.detail?.reason);
  expect(reasons).toEqual(['idle', 'expired']);
});

test('signing out ends the session here and at the identity provider, and closes live connections', async () => {
  const app = await oidcApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  const { cookie } = await signIn(app, ANA);
  const ticket = (await app.inject({ method: 'POST', url: '/api/v1/live/ticket', headers: { cookie, ...ORIGIN } })).json().ticket;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/v1/live?ticket=${ticket}`);
  let closed = 0;
  socket.onclose = (e) => (closed = e.code);
  await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));

  expect((await app.inject({ method: 'POST', url: '/auth/logout', headers: { cookie } })).statusCode).toBe(403);
  const out = await app.inject({ method: 'POST', url: '/auth/logout', headers: { cookie, ...ORIGIN } });
  const redirect = new URL(out.json().redirect);
  expect(redirect.origin + redirect.pathname).toBe(`${idp.issuer}/end-session`);
  expect(redirect.searchParams.get('post_logout_redirect_uri')).toBe(`${PUBLIC}/?signin=signed_out`);
  expect(redirect.searchParams.get('id_token_hint')).toBeTruthy();
  expect(out.headers['set-cookie']).toMatch(/Max-Age=0/);
  expect((await me(app, cookie)).statusCode).toBe(401);
  await vi.waitFor(() => expect(closed).toBe(4401));
  expect((await auditFor(ANA)).map((a) => a.action)).toContain('auth.signed_out');

  // A connection from another site's page is refused.
  const ticket2 = (await app.inject({ method: 'POST', url: '/api/v1/live/ticket', headers: { cookie: (await signIn(app, ANA)).cookie, ...ORIGIN } })).json().ticket;
  const foreign = new WebSocket(`ws://127.0.0.1:${port}/api/v1/live?ticket=${ticket2}`, { headers: { origin: 'https://evil.example' } } as never);
  let refused = 0;
  foreign.onclose = (e) => (refused = e.code);
  await vi.waitFor(() => expect(refused).toBe(4403));
});

test('a disabled person is signed out at once and cannot sign in again', async () => {
  const app = await oidcApp();
  const boss = await signIn(app, BOSS);
  // The first administrator holds both roles and the access configured for them, so they can grant it to others.
  expect((await me(app, boss.cookie)).json()).toMatchObject({ isSystemAdmin: true, isSecurityOfficer: true, level: 'SECRET', caveats: [BOOT] });
  expect((await db.query('select 1 from caveats where name = $1', [BOOT])).rows).toHaveLength(1);
  const ben = await signIn(app, BEN);
  const benId = (await me(app, ben.cookie)).json().id;
  const disable = (id: string, disabled: boolean, reason = 'Left the unit') =>
    app.inject({ method: 'PUT', url: `/api/v1/users/${id}/disabled`, headers: { cookie: boss.cookie, ...ORIGIN }, payload: { disabled, reason } });
  // Only a system administrator, never themselves, and always with a reason.
  expect((await app.inject({ method: 'PUT', url: `/api/v1/users/${benId}/disabled`, headers: { cookie: ben.cookie, ...ORIGIN }, payload: { disabled: true, reason: 'x' } })).statusCode).toBe(403);
  expect((await disable((await me(app, boss.cookie)).json().id, true)).statusCode).toBe(422);
  expect((await disable(benId, true, ' ')).statusCode).toBe(400);

  expect((await disable(benId, true)).statusCode).toBe(200);
  expect((await me(app, ben.cookie)).statusCode).toBe(401);
  expect((await signIn(app, BEN)).location).toBe('/?signin=disabled');
  expect((await app.inject({ url: '/api/v1/me', headers: { authorization: `Bearer ${await idp.token(BEN, CLIENT)}` } })).statusCode).toBe(401);
  expect((await disable(benId, false, 'Returned')).statusCode).toBe(200);
  const back = await signIn(app, BEN);
  expect((await me(app, back.cookie)).statusCode).toBe(200);
  // Ending someone's sessions signs them out everywhere, but they can sign in again.
  const ended = await app.inject({ method: 'POST', url: `/api/v1/users/${benId}/sessions/end`, headers: { cookie: boss.cookie, ...ORIGIN }, payload: { reason: 'Lost laptop' } });
  expect(ended.json()).toEqual({ ended: 1 });
  expect((await me(app, back.cookie)).statusCode).toBe(401);
  expect((await me(app, (await signIn(app, BEN)).cookie)).statusCode).toBe(200);
  const actions = (await auditFor(BEN)).map((a) => a.action);
  expect(actions).toEqual(expect.arrayContaining(['user.disabled', 'auth.refused', 'user.enabled']));
});

test('a sign-in notice must be accepted first, and acceptance is recorded', async () => {
  const app = await oidcApp({ signInNotice: 'You are accessing an information system for authorized use only.' });
  expect((await app.inject('/auth/config')).json().notice).toContain('authorized use only');
  const skipped = await app.inject('/auth/login');
  expect(skipped.headers.location).toBe('/?signin=notice');
  expect((await signIn(app, ANA, '?accept=1')).cookie).not.toBe('');
  expect((await auditFor(ANA)).map((a) => a.action)).toContain('auth.notice_accepted');
});

test('the app can authenticate to the identity provider with a private key instead of a secret', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const keyed = await startIdp({ users: [{ sub: ANA, name: 'Ana Analyst' }], clientId: CLIENT, clientPublicKey: await exportJWK(publicKey) });
  try {
    const app = await buildApp({
      db,
      auth: {
        mode: 'oidc', issuer: keyed.issuer, clientId: CLIENT, clientPrivateKey: await exportPKCS8(privateKey), publicUrl: PUBLIC,
        audience: CLIENT, session: { idleMinutes: 15, maxHours: 12 },
      },
    });
    apps.push(app);
    const login = await app.inject('/auth/login');
    const attempt = cookiesOf(login.headers['set-cookie'])['__Host-military-signin'];
    const at = await fetch(`${login.headers.location}&login_hint=${ANA}`, { redirect: 'manual' });
    const callback = new URL(at.headers.get('location')!);
    const back = await app.inject({ url: callback.pathname + callback.search, headers: { cookie: `__Host-military-signin=${attempt}` } });
    expect(back.headers.location).toBe('/');
  } finally {
    await keyed.close();
  }
});

test('settings are checked when the server starts', () => {
  const base = { OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: CLIENT, OIDC_CLIENT_SECRET: 's', PUBLIC_URL: 'https://plans.example' };
  expect(authConfigFromEnv(base)).toMatchObject({ audience: CLIENT, session: { idleMinutes: 15, maxHours: 12 }, signInNotice: undefined });
  expect(() => authConfigFromEnv({ ...base, PUBLIC_URL: 'http://plans.example' })).toThrow('https');
  expect(() => authConfigFromEnv({ ...base, OIDC_CLIENT_SECRET: '' })).toThrow();
  expect(() => authConfigFromEnv({ ...base, SESSION_IDLE_MINUTES: '0' })).toThrow();
  expect(authConfigFromEnv({ ...base, PUBLIC_URL: 'http://127.0.0.1:3000/', SESSION_IDLE_MINUTES: '30' })).toMatchObject({ publicUrl: 'http://127.0.0.1:3000', session: { idleMinutes: 30 } });
});
