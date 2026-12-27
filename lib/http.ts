import { limitRate, userForToken } from './auth';
import { ToolError } from './errors';
import type { Profile } from './policy';

export const SESSION_COOKIE = 'twiggy_session';

export function sessionToken(request: Request): string | null {
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (bearer) return bearer;
  const cookies = request.headers.get('cookie') ?? '';
  return new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(cookies)?.[1] ?? null;
}

export function sessionCookie(token: string, expiresAt: Date, request: Request): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expiresAt.toUTCString()}${secure}`;
}

export const clientIp = (request: Request) =>
  request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local';

export async function readJson(request: Request): Promise<Record<string, any>> {
  const text = await request.text();
  if (text.length > 100_000) throw new ToolError('TOO_LARGE', 'The request is too large.', 'Send less.', {}, 413);
  if (!text.trim()) return {};
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new ToolError('BAD_JSON', 'The request body must be a JSON object.', 'Fix the body and send it again.', {}, 400);
}

function failure(error: unknown): Response {
  if (error instanceof ToolError) return Response.json({ error: error.toJSON() }, { status: error.status });
  console.error('request failed', error);
  return Response.json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side.', next: 'Try once more.' } }, { status: 500 });
}

type Params = Record<string, string>;
type Context = { params: Promise<any> };

/** A route anyone may call. */
export const open = (work: (request: Request, params: Params) => Promise<unknown>) =>
  async (request: Request, context: Context): Promise<Response> => {
    try {
      // Cookies travel with cross-site requests, so changes must come from our own pages.
      const origin = request.headers.get('origin');
      if (request.method !== 'GET' && origin && request.headers.get('cookie') && URL.parse(origin)?.host !== request.headers.get('host')) {
        throw new ToolError('WRONG_ORIGIN', 'This request came from another website.', 'Use the Twiggy site.', {}, 403);
      }
      const result = await work(request, await context.params);
      return result instanceof Response ? result : Response.json(result);
    } catch (error) {
      return failure(error);
    }
  };

/**
 * A route for a signed-in user, by session cookie or bearer token. A token made
 * for an assistant can order, but it cannot edit the profile, make more tokens or
 * use the chat. Users of /api/eval/token have no other way into the chat, so
 * theirs can chat ('test users'), and nothing more.
 */
export const signedIn = (work: (user: Profile, request: Request, params: Params) => Promise<unknown>, { assistants = true }: { assistants?: boolean | 'test users' } = {}) =>
  open(async (request, params) => {
    const token = sessionToken(request);
    const session = token ? await userForToken(token) : null;
    if (!session) throw new ToolError('SIGN_IN', 'You are not signed in.', 'Log in or send a bearer token.', {}, 401);
    if (session.kind === 'mcp' && !(assistants === 'test users' ? session.user.kind === 'eval' : assistants)) {
      throw new ToolError('NOT_FOR_ASSISTANTS', 'An assistant token cannot do this.', 'Ask the user to do it on the Twiggy site.', {}, 403);
    }
    await limitRate(`api:${session.user.id}`, 300, 60);
    return work(session.user, request, params);
  });
