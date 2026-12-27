import { z } from 'zod';
import { searchRestaurants } from '@/lib/catalog';
import { ToolError } from '@/lib/errors';
import { signedIn } from '@/lib/http';

const number = z.coerce.number().min(0).optional();
// Strict, so a misspelt filter is refused and not silently ignored.
const filters = z.strictObject({
  query: z.string().max(100).optional(),
  cuisine: z.string().max(60).optional(),
  veg_only: z.stringbool().optional(),
  min_spice: number, max_spice: number, max_price: number, min_rating: number, max_eta_minutes: number, limit: number,
  sort_by: z.enum(['rating', 'price', 'eta']).optional(),
  city: z.string().max(60).optional(),
});

export const GET = signedIn(async (user, request) => {
  const given = [...new URL(request.url).searchParams].filter(([, value]) => value.trim());
  const parsed = filters.safeParse(Object.fromEntries(given));
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    throw new ToolError('BAD_FILTER', [...path, message].join(': '), `The filters are ${Object.keys(filters.shape).join(', ')}.`, {}, 400);
  }
  return searchRestaurants(user, parsed.data);
});
