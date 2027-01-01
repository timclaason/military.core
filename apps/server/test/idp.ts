/**
 * A small OpenID Connect identity provider for tests and local trials of single sign-on. Not for real use: it signs
 * in whoever is picked from a list. It can also be told to misbehave, so tests can check that bad tokens are refused.
 */
import { createHash, randomBytes } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type JWK, SignJWT, exportJWK, generateKeyPair, importJWK, jwtVerify } from 'jose';

export interface IdpUser {
  sub: string;
  name: string;
  email?: string;
}

export interface Idp {
  issuer: string;
  /** Signs a bearer token, as an API client would get one. */
  token: (sub: string, audience: string, expires?: string) => Promise<string>;
  /** Changes the next ID tokens, to check they are refused. */
  tamper: { nonce?: string; audience?: string; expired?: boolean; issuer?: string };
  /** Who last ended their session here. */
  endedSessions: string[];
  close: () => Promise<void>;
}

export async function startIdp(options: {
  users: IdpUser[];
  clientId: string;
  clientSecret?: string;
  /** Accepts private_key_jwt client authentication with this public key. */
  clientPublicKey?: JWK;
  port?: number;
}): Promise<Idp> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { sub: string; nonce: string; challenge: string; redirectUri: string }>();
  const tamper: Idp['tamper'] = {};
  const endedSessions: string[] = [];
  let issuer = '';

  const sign = (claims: Record<string, unknown>, sub: string, audience: string, expires: string, iss = issuer) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setSubject(sub).setIssuer(iss)
      .setAudience(audience).setIssuedAt().setExpirationTime(expires).sign(privateKey);

  const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) => new Promise<URLSearchParams>((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(new URLSearchParams(data)));
  });
  const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  async function clientAuthenticated(req: IncomingMessage, body: URLSearchParams): Promise<boolean> {
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (basic && options.clientSecret) {
      // Each part is form-encoded before joining (RFC 6749, section 2.3.1).
      const [id, secret] = Buffer.from(basic, 'base64').toString().split(':').map((v) => decodeURIComponent(v.replaceAll('+', ' ')));
      return id === options.clientId && secret === options.clientSecret;
    }
    const assertion = body.get('client_assertion');
    if (assertion && options.clientPublicKey) {
      const key = await importJWK(options.clientPublicKey, 'RS256');
      const ok = await jwtVerify(assertion, key, { issuer: options.clientId, subject: options.clientId }).then(() => true, () => false);
      return ok;
    }
    return false;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    if (url.pathname === '/.well-known/openid-configuration') {
      return send(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        end_session_endpoint: `${issuer}/end-session`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'private_key_jwt'],
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (url.pathname === '/jwks') return send(res, 200, { keys: [jwk] });
    if (url.pathname === '/authorize') {
      const p = url.searchParams;
      if (p.get('client_id') !== options.clientId || p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) {
        return send(res, 400, 'Bad authorization request', 'text/plain');
      }
      const user = options.users.find((u) => u.sub === p.get('login_hint'));
      if (!user) {
        // A page to pick who signs in, for trying the app in a browser.
        const hidden = [...p].filter(([k]) => k !== 'login_hint')
          .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`).join('');
        const buttons = options.users.map((u) => `<button name="login_hint" value="${escape(u.sub)}">${escape(u.name)}</button>`).join(' ');
        return send(res, 200, `<!doctype html><title>Test identity provider</title><h1>Test identity provider</h1>
          <p>Not for real use. Sign in as:</p><form action="/authorize">${hidden}${buttons}</form>`, 'text/html; charset=utf-8');
      }
      const code = randomBytes(16).toString('hex');
      codes.set(code, { sub: user.sub, nonce: p.get('nonce') ?? '', challenge: p.get('code_challenge')!, redirectUri: p.get('redirect_uri')! });
      const back = new URL(p.get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', p.get('state') ?? '');
      back.searchParams.set('iss', issuer);
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const body = await readBody(req);
      if (!(await clientAuthenticated(req, body))) return send(res, 401, { error: 'invalid_client' });
      const grant = codes.get(body.get('code') ?? '');
      codes.delete(body.get('code') ?? '');
      const verifier = body.get('code_verifier') ?? '';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (!grant || grant.redirectUri !== body.get('redirect_uri') || grant.challenge !== challenge) {
        return send(res, 400, { error: 'invalid_grant' });
      }
      const user = options.users.find((u) => u.sub === grant.sub)!;
      const idToken = await sign(
        { nonce: tamper.nonce ?? grant.nonce, name: user.name, ...(user.email && { email: user.email }) },
        user.sub, tamper.audience ?? options.clientId, tamper.expired ? '-5m' : '5m', tamper.issuer ?? issuer,
      );
      return send(res, 200, { access_token: randomBytes(16).toString('hex'), token_type: 'Bearer', expires_in: 300, id_token: idToken });
    }
    if (url.pathname === '/end-session') {
      endedSessions.push(url.searchParams.get('id_token_hint') ?? '');
      const back = url.searchParams.get('post_logout_redirect_uri');
      res.writeHead(back ? 302 : 200, back ? { location: back } : {});
      return res.end(back ? undefined : 'Signed out');
    }
    send(res, 404, 'Not found', 'text/plain');
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    issuer,
    token: (sub, audience, expires = '5m') => sign({}, sub, audience, expires),
    tamper,
    endedSessions,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
