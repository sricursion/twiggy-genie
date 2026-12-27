import { createHash, randomBytes } from 'node:crypto';
import { Client, StreamableHTTPClientTransport, type OAuthClientProvider } from '@modelcontextprotocol/client';
import { beforeAll, describe, expect, it } from 'vitest';
import { GET as serverInfo } from '../app/.well-known/oauth-authorization-server/route';
import { GET as resourceInfo } from '../app/.well-known/oauth-protected-resource/[[...path]]/route';
import { POST as guest } from '../app/api/auth/guest/route';
import { PATCH as editProfile } from '../app/api/profile/route';
import { DELETE as disconnect } from '../app/api/tokens/route';
import { POST as approve } from '../app/oauth/approve/route';
import { POST as register } from '../app/oauth/register/route';
import { POST as token } from '../app/oauth/token/route';
import { handleMcp } from '../lib/mcp';
import { isLive, startDatabase } from './helpers';

const ORIGIN = process.env.TWIGGY_URL ?? 'http://localhost';
const BACK = 'https://claude.ai/api/mcp/auth_callback';
const routes: Record<string, (request: Request, context: any) => Promise<Response>> = {
  'GET /.well-known/oauth-protected-resource/mcp': resourceInfo, 'GET /.well-known/oauth-protected-resource': resourceInfo,
  'GET /.well-known/oauth-authorization-server': serverInfo, 'POST /oauth/register': register, 'POST /oauth/token': token,
  'POST /oauth/approve': approve, 'POST /api/auth/guest': guest, 'DELETE /api/tokens': disconnect, 'PATCH /api/profile': editProfile,
  'POST /mcp': handleMcp, 'GET /mcp': handleMcp,
};

async function send(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const request = new Request(new URL(input, ORIGIN), { redirect: 'manual', ...init });
  if (isLive) return fetch(request);
  const route = routes[`${request.method} ${new URL(request.url).pathname}`];
  return route ? route(request, { params: Promise.resolve({}) }) : new Response('not found', { status: 404 });
}
const form = (values: Record<string, string>) => new URLSearchParams(values);

async function signIn() {
  const response = await send('/api/auth/guest', { method: 'POST', body: '{}' });
  return response.headers.get('set-cookie')!.split(';')[0];
}
const enrol = async (redirect_uris: unknown = [BACK]) =>
  send('/oauth/register', { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris }) });

/** What the browser sends when the user presses Allow. */
async function ask(cookie: string, client_id: string, change: Record<string, string> = {}, headers: Record<string, string> = {}) {
  const verifier = randomBytes(32).toString('base64url');
  const response = await send('/oauth/approve', {
    method: 'POST', headers: { cookie, ...headers },
    body: form({
      client_id, redirect_uri: BACK, response_type: 'code', state: 's1', resource: `${ORIGIN}/mcp`, decision: 'allow',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...change,
    }),
  });
  const location = response.headers.get('location');
  return { response, verifier, to: location ? new URL(location) : null };
}
const trade = (code: string, client_id: string, code_verifier: string, more = {}) =>
  send('/oauth/token', { method: 'POST', body: form({ grant_type: 'authorization_code', code, client_id, code_verifier, redirect_uri: BACK, ...more }) });

let cookie: string, id: string;
beforeAll(async () => {
  await startDatabase();
  cookie = await signIn();
  id = (await (await enrol()).json()).client_id;
});

describe('signing in from claude.ai or ChatGPT', () => {
  it('takes the official client from a plain address to a working connection', async () => {
    let info: any, tokens: any, verifier = '', sentTo: URL | undefined;
    const authProvider: OAuthClientProvider = {
      redirectUrl: BACK,
      clientMetadata: { client_name: 'Claude', redirect_uris: [BACK], token_endpoint_auth_method: 'none' },
      state: () => 'xyz',
      clientInformation: () => info, saveClientInformation: (value) => { info = value; },
      tokens: () => tokens, saveTokens: (value) => { tokens = value; },
      codeVerifier: () => verifier, saveCodeVerifier: (value) => { verifier = value; },
      redirectToAuthorization: (url) => { sentTo = url; },
    };
    const open = () => new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), { authProvider, fetch: (url, init) => send(url, init) });
    const first = open();
    await expect(new Client({ name: 'tests', version: '1.0.0' }).connect(first)).rejects.toThrow();
    expect(sentTo!.pathname).toBe('/oauth/authorize');
    const pressed = await send('/oauth/approve', { method: 'POST', headers: { cookie }, body: form({ ...Object.fromEntries(sentTo!.searchParams), decision: 'allow' }) });
    expect(pressed.status).toBe(303);
    const back = new URL(pressed.headers.get('location')!);
    expect(back.origin + back.pathname).toBe(BACK);
    expect(back.searchParams.get('state')).toBe('xyz');
    await first.finishAuth(back.searchParams);
    const client = new Client({ name: 'tests', version: '1.0.0' });
    await client.connect(open());
    expect((await client.listTools()).tools).toHaveLength(8);
    expect((await client.callTool({ name: 'view_cart', arguments: {} })).isError).toBeFalsy();
  });

  it('gives a token that can order but not edit the profile, and that the user can cut off', async () => {
    const mine = await signIn();
    const { verifier, to } = await ask(mine, id);
    const { access_token, token_type } = await (await trade(to!.searchParams.get('code')!, id, verifier)).json();
    expect(token_type).toBe('Bearer');
    const headers = { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' };
    const list = () => send('/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect((await list()).status).toBe(200);
    expect((await send('/api/profile', { method: 'PATCH', headers, body: '{"allergens":[]}' })).status).toBe(403);
    expect((await send('/oauth/approve', { method: 'POST', headers: { authorization: headers.authorization }, body: form({}) })).status).toBe(403);
    await send('/api/tokens', { method: 'DELETE', headers: { cookie: mine } });
    expect((await list()).status).toBe(401);
  });

  it('takes a code once, and only from the client and browser session it was made for', async () => {
    const other = (await (await enrol()).json()).client_id;
    const good = await ask(cookie, id);
    const code = good.to!.searchParams.get('code')!;
    expect((await trade(code, id, good.verifier)).status).toBe(200);
    expect((await trade(code, id, good.verifier)).status).toBe(400);
    for (const attempt of [
      (c: string, v: string) => trade(c, other, v),
      (c: string) => trade(c, id, randomBytes(32).toString('base64url')),
      (c: string) => trade(c, id, ''),
      (c: string, v: string) => trade(c, id, v, { redirect_uri: 'https://evil.example/' }),
    ]) {
      const { verifier, to } = await ask(cookie, id);
      const response = await attempt(to!.searchParams.get('code')!, verifier);
      expect([response.status, (await response.json()).error]).toEqual([400, 'invalid_grant']);
    }
  });

  it('never sends the browser to an address the client did not register', async () => {
    for (const redirect_uri of ['https://evil.example/', `${BACK}/x`, `${BACK}?a=1`, 'https://claude.ai.evil.example/api/mcp/auth_callback', '']) {
      const { response, to } = await ask(cookie, id, { redirect_uri });
      expect([response.status, to]).toEqual([400, null]);
    }
    for (const bad of ['http://evil.example/', 'javascript://x/%0aalert(1)', 'data:text/html,x', 'https://a.example/#x', 'https://u:p@a.example/', '', 5]) {
      expect((await enrol([bad])).status).toBe(400);
    }
    expect((await enrol([])).status).toBe(400);
    const local = (await (await enrol(['http://127.0.0.1:1234/cb'])).json()).client_id;
    expect((await ask(cookie, local, { redirect_uri: 'http://127.0.0.1:9999/cb' })).response.status).toBe(303);
    expect((await ask(cookie, local, { redirect_uri: 'http://127.0.0.1:9999/other' })).response.status).toBe(400);
  });

  it('refuses requests without PKCE, for another server, from another website or without a login', async () => {
    for (const change of [{ code_challenge: '' }, { code_challenge_method: 'plain' }, { response_type: 'token' }, { resource: 'https://evil.example/mcp' }, { client_id: 'nobody' }] as Record<string, string>[]) {
      expect((await ask(cookie, id, change)).response.status).toBe(400);
    }
    expect((await ask(cookie, id, {}, { origin: 'https://evil.example' })).response.status).toBe(403);
    expect((await ask('', id)).response.status).toBe(401);
    const no = await ask(cookie, id, { decision: 'deny' });
    expect([no.to!.searchParams.get('error'), no.to!.searchParams.get('code')]).toEqual(['access_denied', null]);
  });
});
