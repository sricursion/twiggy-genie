import { createUser, issueToken, limitRate } from '@/lib/auth';
import { clientIp, open, readJson, sessionCookie } from '@/lib/http';

/** One click in, with a profile that can be edited later. */
export const POST = open(async (request) => {
  await limitRate(`guest:${clientIp(request)}`, 100, 3600);
  const body = await readJson(request);
  const { user } = await createUser({ diet: 'veg', city: 'Bengaluru', budget: 500, ...body, kind: 'guest', name: 'Guest' });
  const { token, expiresAt } = await issueToken(user.id, 'session');
  return Response.json({ user }, { status: 201, headers: { 'Set-Cookie': sessionCookie(token, expiresAt, request) } });
});
