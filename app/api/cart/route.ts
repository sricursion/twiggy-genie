import { z } from 'zod';
import { changeCart, clearCart, viewCart } from '@/lib/cart';
import { ToolError } from '@/lib/errors';
import { readJson, signedIn } from '@/lib/http';

const change = z.strictObject({
  dish_id: z.string(),
  quantity: z.number().int().optional(),
  mode: z.enum(['add', 'set', 'remove']).optional(),
  restaurant_id: z.string().optional(),
  replaces_dish_id: z.string().optional(),
  replace_cart: z.boolean().optional(),
});

export const GET = signedIn((user) => viewCart(user));

export const POST = signedIn(async (user, request) => {
  const parsed = change.safeParse(await readJson(request));
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    throw new ToolError('BAD_INPUT', [...path, message].join(': '), 'Correct it and try again.', {}, 400);
  }
  return changeCart(user, parsed.data);
});

export const DELETE = signedIn((user) => clearCart(user));
