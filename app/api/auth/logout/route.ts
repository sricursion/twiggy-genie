import { revokeToken } from '@/lib/auth';
import { open, sessionCookie, sessionToken } from '@/lib/http';

export const POST = open(async (request) => {
  const token = sessionToken(request);
  if (token) await revokeToken(token);
  return Response.json({ ok: true }, { headers: { 'Set-Cookie': sessionCookie('', new Date(0), request) } });
});
