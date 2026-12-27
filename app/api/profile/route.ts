import { updateProfile } from '@/lib/auth';
import { readJson, signedIn } from '@/lib/http';

const FIELDS = ['name', 'diet', 'allergens', 'city', 'address', 'budget'];

export const GET = signedIn(async (user) => ({ user }));

export const PATCH = signedIn(async (user, request) => {
  const body = await readJson(request);
  return updateProfile(user, Object.fromEntries(Object.entries(body).filter(([key]) => FIELDS.includes(key))));
}, { assistants: false });
