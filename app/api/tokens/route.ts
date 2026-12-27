import { issueToken, limitRate, revokeAssistants } from '@/lib/auth';
import { signedIn } from '@/lib/http';

/** A token for connecting another assistant to this user's Twiggy account. */
export const POST = signedIn(async (user) => {
  await limitRate(`tokens:${user.id}`, 10, 3600);
  const { token, expiresAt } = await issueToken(user.id, 'mcp');
  return Response.json({ token, expires_at: expiresAt.toISOString() }, { status: 201 });
}, { assistants: false });

export const DELETE = signedIn(async (user) => ({ revoked: await revokeAssistants(user.id) }), { assistants: false });
