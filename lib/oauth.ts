import { issueToken, limitRate } from './auth';
import { db } from './db';
import { ToolError } from './errors';
import { clientIp, readJson } from './http';
import type { Profile } from './policy';
import { randomId, sha256Base64url, sha256 } from './secrets';

/**
 * Sign-in for assistants that cannot paste a token, such as claude.ai and
 * ChatGPT: OAuth 2.1 with PKCE, for clients that register themselves. What comes
 * out is the same kind of token as on the Connect screen, with the same limits.
 */

const CODE_MINUTES = 5;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const NOT_AN_APP = ['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'ftp:', 'ws:', 'wss:'];

export function originOf(headers: Headers, url?: string): string {
  const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? new URL(url!).host;
  const scheme = headers.get('x-forwarded-proto')?.split(',')[0] ?? (url ? new URL(url).protocol.slice(0, -1) : 'http');
  return `${scheme}://${host}`;
}

export const resourceMetadata = (origin: string) => ({
  resource: `${origin}/mcp`,
  authorization_servers: [origin],
  bearer_methods_supported: ['header'],
  resource_name: 'Twiggy Genie',
});

export const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/oauth/token`,
  registration_endpoint: `${origin}/oauth/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  authorization_response_iss_parameter_supported: true,
});

const refuse = (code: string, message: string, status = 400) => new ToolError(code, message, 'Start again from the assistant.', {}, status);

/** For the endpoints that programs call. They use no cookies, so any website may call them. */
export const forPrograms = (work: (request: Request) => Promise<object>, status = 200) => async (request: Request): Promise<Response> => {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  try {
    return Response.json(await work(request), { status, headers });
  } catch (error) {
    if (!(error instanceof ToolError)) console.error('oauth failed', error);
    const known = error instanceof ToolError ? error : new ToolError('server_error', 'Something went wrong on our side.', '', {}, 500);
    const code = /^[a-z_]+$/.test(known.code) ? known.code : 'invalid_request';
    return Response.json({ error: code, error_description: known.message }, { status: known.status, headers });
  }
};

function canReturnTo(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 1000) return false;
  const url = URL.parse(uri);
  if (!url || url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return LOOPBACK.includes(url.hostname);
  // Desktop apps such as Cursor have an address scheme of their own.
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(uri) && !NOT_AN_APP.includes(url.protocol);
}

/** Exact match, except that a program on the user's own computer may pick any port. */
function sameAddress(registered: string, given: string): boolean {
  if (registered === given) return true;
  const [a, b] = [URL.parse(registered), URL.parse(given)];
  if (!a || !b || a.protocol !== 'http:' || !LOOPBACK.includes(a.hostname)) return false;
  a.port = b.port = '';
  return a.href === b.href;
}

export async function register(request: Request) {
  await limitRate(`oauth-register:${clientIp(request)}`, 100, 3600);
  const body = await readJson(request);
  const uris: unknown = body.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(canReturnTo)) {
    throw refuse('invalid_redirect_uri', 'redirect_uris must be https addresses, or addresses on the user\'s own computer.');
  }
  const name = String(body.client_name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 60) || 'An assistant';
  const id = randomId('twc_', 16);
  await (await db()).query('insert into oauth_clients (id, name, redirect_uris) values ($1, $2, $3)', [id, name, uris]);
  return {
    client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
    grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none',
  };
}

export type Asked = Record<string, string | undefined>;

/** Checks what an assistant asks for. Until this passes, the browser is not sent anywhere. */
export async function checkAsked(asked: Asked, origin: string) {
  const [client] = await (await db()).query<{ id: string; name: string; redirect_uris: string[] }>(
    'select id, name, redirect_uris from oauth_clients where id = $1', [asked.client_id ?? '']);
  if (!client) throw refuse('invalid_client', 'Twiggy does not know this assistant.');
  const back = asked.redirect_uri ?? '';
  if (!canReturnTo(back) || !client.redirect_uris.some((uri) => sameAddress(uri, back))) {
    throw refuse('invalid_redirect_uri', 'This assistant asked to be sent to an address it did not register.');
  }
  if (asked.response_type !== 'code') throw refuse('unsupported_response_type', 'response_type must be "code".');
  if (asked.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(asked.code_challenge ?? '')) {
    throw refuse('invalid_request', 'A PKCE code_challenge with the method S256 is needed.');
  }
  if (asked.resource) {
    const url = URL.parse(asked.resource);
    if (url?.origin !== origin || !/^\/(mcp\/?)?$/.test(url.pathname)) throw refuse('invalid_target', 'This sign-in is only for the Twiggy server.');
  }
  return { client, back, challenge: asked.code_challenge! };
}

/** The user pressed a button on the consent page. */
export async function decide(user: Profile, request: Request): Promise<Response> {
  const origin = originOf(request.headers, request.url);
  const asked = Object.fromEntries([...(await request.formData())].map(([key, value]) => [key, String(value)])) as Asked;
  const { client, back, challenge } = await checkAsked(asked, origin);
  const target = new URL(back);
  if (asked.decision === 'allow') {
    const code = randomId('', 32);
    await (await db()).query(
      `insert into oauth_codes (code_hash, client_id, user_id, redirect_uri, challenge, expires_at)
       values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))`,
      [sha256(code), client.id, user.id, back, challenge, CODE_MINUTES]);
    target.searchParams.set('code', code);
  } else {
    target.searchParams.set('error', 'access_denied');
  }
  if (asked.state) target.searchParams.set('state', asked.state);
  target.searchParams.set('iss', origin);
  return new Response(null, { status: 303, headers: { Location: target.href, 'Cache-Control': 'no-store' } });
}

export async function exchange(request: Request) {
  await limitRate(`oauth-token:${clientIp(request)}`, 300, 300);
  const given = new URLSearchParams((await request.text()).slice(0, 10_000));
  if (given.get('grant_type') !== 'authorization_code') throw refuse('unsupported_grant_type', 'grant_type must be "authorization_code".');
  // Taking the code out and reading it is one step, so it works once, whatever else is wrong.
  const [row] = await (await db()).query<{ client_id: string; user_id: string; redirect_uri: string; challenge: string; alive: boolean }>(
    'delete from oauth_codes where code_hash = $1 returning client_id, user_id, redirect_uri, challenge, expires_at > now() as alive',
    [sha256(given.get('code') ?? '')]);
  const back = given.get('redirect_uri');
  if (!row?.alive || row.client_id !== given.get('client_id') || (back !== null && back !== row.redirect_uri)
    || sha256Base64url(given.get('code_verifier') ?? '') !== row.challenge) {
    throw refuse('invalid_grant', 'This code is wrong, used or expired.');
  }
  const { token, expiresAt } = await issueToken(row.user_id, 'mcp');
  return { access_token: token, token_type: 'Bearer', expires_in: Math.floor((expiresAt.getTime() - Date.now()) / 1000) };
}
