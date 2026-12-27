import { z } from 'zod';
import { createUser, issueToken, limitRate } from '@/lib/auth';
import { ToolError } from '@/lib/errors';
import { clientIp, open, readJson, sessionCookie } from '@/lib/http';

const credentials = z.object({
  name: z.string().trim().min(1, 'Enter your name.').max(60),
  email: z.email('Enter a valid email.').max(200),
  password: z.string().min(8, 'Use at least 8 characters for the password.').max(200),
});

export const POST = open(async (request) => {
  await limitRate(`signup:${clientIp(request)}`, 20, 3600);
  const body = await readJson(request);
  const parsed = credentials.safeParse(body);
  if (!parsed.success) {
    throw new ToolError('BAD_INPUT', parsed.error.issues[0].message, 'Correct it and try again.', {}, 400);
  }
  const { user, notes } = await createUser({
    ...body, ...parsed.data, email: parsed.data.email.toLowerCase(), kind: 'member',
  });
  const { token, expiresAt } = await issueToken(user.id, 'session');
  return Response.json({ user, notes }, { status: 201, headers: { 'Set-Cookie': sessionCookie(token, expiresAt, request) } });
});
