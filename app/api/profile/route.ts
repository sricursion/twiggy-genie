import { updateProfile } from '@/lib/auth';
import { dropBlocked } from '@/lib/cart';
import { readJson, signedIn } from '@/lib/http';

const FIELDS = ['name', 'diet', 'allergens', 'city', 'address', 'budget'];

export const GET = signedIn(async (user) => ({ user }));

export const PATCH = signedIn(async (user, request) => {
  const body = await readJson(request);
  const saved = await updateProfile(user, Object.fromEntries(Object.entries(body).filter(([key]) => FIELDS.includes(key))));
  return { ...saved, removed_from_cart: await dropBlocked(saved.user) };
}, { assistants: false });
