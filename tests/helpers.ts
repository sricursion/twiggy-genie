import { PGlite } from '@electric-sql/pglite';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { POST as evalToken } from '../app/api/eval/token/route';
import { db, embedded, useDatabase } from '../lib/db';
import { handleMcp } from '../lib/mcp';
import { setupDatabase } from '../lib/setup';

const LIVE = process.env.TWIGGY_URL;

/** Tests run in memory, or against a deployed site when TWIGGY_URL is set. */
export const isLive = Boolean(LIVE);
const origin = LIVE ?? 'http://twiggy.test';

export async function startDatabase() {
  if (isLive) return;
  useDatabase(embedded(await PGlite.create()));
  await setupDatabase(await db());
}

export const sql = async (text: string, params: unknown[] = []) => (await db()).query(text, params);

export async function requestToken(profile: unknown): Promise<Response> {
  const request = new Request(`${origin}/api/eval/token`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile),
  });
  return isLive ? fetch(request) : evalToken(request, { params: Promise.resolve({}) });
}

export type Era = 'legacy' | 'modern';
export const send = (request: Request) => (isLive ? fetch(request) : handleMcp(request));

export async function connect(profile: object, era: Era = 'legacy') {
  const { token } = await (await requestToken(profile)).json();
  return connectWith(token, era);
}

export async function connectWith(token: string, era: Era = 'legacy') {
  const client = new Client({ name: 'tests', version: '1.0.0' },
    era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {});
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
    fetch: (url, init) => send(new Request(url, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return {
    token,
    client,
    /** Returns the structured result, or { error } when the tool refused. */
    async call(name: string, args: Record<string, unknown> = {}): Promise<any> {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as any[])[0].text as string;
      if (!result.isError) return result.structuredContent;
      try {
        return JSON.parse(text);
      } catch {
        return { error: { code: 'PROTOCOL', message: text } };
      }
    },
  };
}
export type Session = Awaited<ReturnType<typeof connectWith>>;
