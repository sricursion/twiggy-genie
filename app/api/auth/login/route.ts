import { checkLogin, issueToken, limitRate } from '@/lib/auth';
import { resetDemoUser } from '@/lib/demo';
import { clientIp, open, readJson, sessionCookie } from '@/lib/http';

export const POST = open(async (request) => {
  const body = await readJson(request);
  const email = String(body.email ?? '').trim().toLowerCase().slice(0, 200);
  await limitRate(`login:${clientIp(request)}`, 30, 300);
  await limitRate(`login:${email}`, 30, 300);
  const user = await resetDemoUser(await checkLogin(email, String(body.password ?? '').slice(0, 200)));
  const { token, expiresAt } = await issueToken(user.id, 'session');
  return Response.json({ user }, { headers: { 'Set-Cookie': sessionCookie(token, expiresAt, request) } });
});
