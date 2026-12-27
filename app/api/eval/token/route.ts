import { createUser, issueToken, limitRate } from '@/lib/auth';
import { clientIp, open, readJson } from '@/lib/http';

// Creates a throwaway user with the given profile and returns an MCP bearer
// token for it. Missing fields get defaults, because test harnesses vary.
export const POST = open(async (request) => {
  await limitRate(`eval:${clientIp(request)}`, 120, 60);
  await limitRate('eval:all', 50_000, 86_400);
  const body = await readJson(request);
  const profile = body.profile && typeof body.profile === 'object' ? { ...body, ...body.profile } : body;
  const { user, notes } = await createUser({
    kind: 'eval',
    name: 'Test user',
    diet: profile.diet,
    allergens: profile.allergens ?? profile.allergies,
    city: profile.city,
    address: profile.address,
    budget: profile.budget,
  });
  const { token, expiresAt } = await issueToken(user.id, 'mcp');
  return {
    token,
    expires_at: expiresAt.toISOString(),
    profile: {
      diet: user.diet,
      allergens: [...user.allergens, ...user.other_allergens],
      city: user.city,
      address: user.address,
      budget: user.budget,
    },
    notes,
  };
});
