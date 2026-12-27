import { reloadUser } from './auth';
import { db, type Queryable } from './db';
import { ToolError } from './errors';
import { distanceKm, etaMinutes, travelMinutes } from './geo';
import { acknowledgementReasons, checkDish, type Block, type Dish, type Profile } from './policy';
import { nextShares, type Share } from './split';

export const MAX_QUANTITY = 50;

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: Dish['veg_type'];
  spice_level: number;
  allergens: string[];
  added_by: Share[];
}

export interface CartState {
  version: number;
  restaurant: { id: string; name: string; city: string; is_open: boolean } | null;
  lines: CartLine[];
  total: number;
  travel: number | null;
  prep: number;
  blocked: { line: CartLine; blocks: Block[] }[];
}

/** Every write to a cart takes this lock first, so writers queue up. */
export async function lockCart(q: Queryable, userId: string) {
  await q.query('insert into carts (user_id) values ($1) on conflict do nothing', [userId]);
  const [cart] = await q.query('select restaurant_id, version from carts where user_id = $1 for update', [userId]);
  return cart as { restaurant_id: string | null; version: number };
}

/** Reads the cart with live prices, live open state and a fresh policy check. */
export async function readCart(q: Queryable, user: Profile): Promise<CartState> {
  const [cart] = await q.query(
    `select c.version, r.id, r.name, r.city, r.is_open, r.lat, r.lng
     from carts c left join restaurants r on r.id = c.restaurant_id where c.user_id = $1`, [user.id]);
  const rows = await q.query<Dish & { quantity: number; added_by: Share[] }>(
    `select d.*, i.quantity, i.added_by from cart_items i join dishes d on d.id = i.dish_id
     where i.user_id = $1 order by i.added_at, d.id`, [user.id]);
  const checked = rows.map((row) => ({
    line: {
      dish_id: row.id,
      name: row.name,
      quantity: row.quantity,
      unit_price: row.price,
      line_total: row.price * row.quantity,
      veg_type: row.veg_type,
      spice_level: row.spice_level,
      allergens: row.allergens,
      added_by: row.added_by,
    },
    blocks: checkDish(row, user),
  }));
  return {
    version: cart?.version ?? 0,
    restaurant: cart?.id ? { id: cart.id, name: cart.name, city: cart.city, is_open: cart.is_open } : null,
    lines: checked.map((c) => c.line),
    total: checked.reduce((sum, c) => sum + c.line.line_total, 0),
    travel: cart?.id ? travelMinutes(distanceKm(cart as any, user)) : null,
    prep: Math.max(0, ...rows.map((row) => row.prep_minutes)),
    blocked: checked.filter((c) => c.blocks.length),
  };
}

/** Restaurants deliver only within their own city. */
export function refuseOtherCity(restaurant: { name: string; city: string }, user: Profile) {
  if (restaurant.city === user.city) return;
  throw new ToolError('OUT_OF_AREA', `${restaurant.name} is in ${restaurant.city} and cannot deliver to ${user.city}.`,
    `Call search_restaurants without a city to see what delivers in ${user.city}. If the user has moved, they can change the city in their Twiggy profile.`, {}, 422);
}

export function warningsFor(user: Profile, cart: CartState): string[] {
  const warnings: string[] = [];
  if (cart.restaurant && !cart.restaurant.is_open) warnings.push(`${cart.restaurant.name} is closed right now.`);
  if (cart.restaurant && cart.restaurant.city !== user.city) {
    warnings.push(`${cart.restaurant.name} is in ${cart.restaurant.city} but your address is in ${user.city}. It cannot deliver there.`);
  }
  if (user.other_allergens.length && cart.lines.length) {
    warnings.push(`The menu data does not track ${user.other_allergens.join(', ')}. Check with the restaurant before you eat.`);
  }
  return warnings;
}

export function cartView(user: Profile, cart: CartState) {
  const over = user.budget !== null && cart.total > user.budget ? cart.total - user.budget : 0;
  const reasons = acknowledgementReasons(cart.total, user.budget);
  return {
    restaurant: cart.restaurant && {
      restaurant_id: cart.restaurant.id, name: cart.restaurant.name, is_open: cart.restaurant.is_open,
    },
    items: cart.lines,
    item_count: cart.lines.reduce((sum, line) => sum + line.quantity, 0),
    total: cart.total,
    currency: 'INR',
    eta_minutes: cart.lines.length ? etaMinutes(cart.prep, cart.travel) : null,
    delivery_address: user.address,
    budget: user.budget,
    over_budget_by: over,
    needs_second_yes: reasons.length > 0,
    warnings: warningsFor(user, cart),
  };
}

export async function viewCart(user: Profile) {
  const cart = await readCart(await db(), user);
  return {
    ...cartView(user, cart),
    message: cart.lines.length
      ? 'Call preview_order when the user is happy with the cart.'
      : 'The cart is empty. Call search_restaurants to find dishes.',
  };
}

export interface CartChange {
  dish_id: string;
  quantity?: number;
  mode?: 'add' | 'set' | 'remove';
  restaurant_id?: string;
  replaces_dish_id?: string;
  replace_cart?: boolean;
  added_by?: string;
}

export async function changeCart(user: Profile, change: CartChange) {
  const dishId = change.dish_id.trim().toUpperCase();
  const mode = change.mode ?? 'add';
  const removing = mode === 'remove' || (mode === 'set' && change.quantity === 0);
  if (!removing && change.quantity !== undefined && (!Number.isInteger(change.quantity) || change.quantity < 1 || change.quantity > MAX_QUANTITY)) {
    throw new ToolError('BAD_QUANTITY', `Quantity must be a whole number from 1 to ${MAX_QUANTITY}.`,
      'Call add_to_cart again with a valid quantity.', {}, 400);
  }

  return (await db()).tx(async (q) => {
    const locked = await lockCart(q, user.id);
    const fresh = await reloadUser(q, user.id);
    const existing = await q.query('select dish_id, quantity, added_by from cart_items where user_id = $1', [user.id]);
    const inCart = (id: string) => existing.find((row) => row.dish_id === id);

    if (removing) {
      if (!inCart(dishId)) {
        throw new ToolError('NOT_IN_CART', `${dishId.slice(0, 20)} is not in the cart.`, 'Call view_cart to see what is.', {}, 404);
      }
      await q.query('delete from cart_items where user_id = $1 and dish_id = $2', [user.id, dishId]);
    } else {
      const [dish] = await q.query<Dish>('select * from dishes where id = $1', [dishId]);
      if (!dish) {
        throw new ToolError('DISH_NOT_FOUND', `There is no dish with id ${dishId.slice(0, 20)}.`,
          'Use a dish_id from search_restaurants or get_menu.', {}, 404);
      }
      const [restaurant] = await q.query(
        'select id, name, city, is_open from restaurants where id = $1', [dish.restaurant_id]);
      if (change.restaurant_id && change.restaurant_id.trim().toUpperCase() !== restaurant.id) {
        throw new ToolError('WRONG_RESTAURANT', `${dish.name} (${dish.id}) is sold by ${restaurant.name} (${restaurant.id}), not ${change.restaurant_id.slice(0, 20)}.`,
          'Check the ids with get_menu.');
      }
      const blocks = checkDish(dish, fresh);
      if (blocks.length) {
        throw new ToolError(blocks[0].code, `${dish.name} was not added. It ${blocks.map((b) => b.reason).join('; it ')}.`,
          'Do not retry this dish. Offer the user a different one from search_restaurants or get_menu, which only list dishes they can eat.',
          { dish_id: dish.id, reasons: blocks.map((b) => b.reason) }, 422);
      }
      if (!restaurant.is_open) {
        throw new ToolError('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders.`,
          'Search for another restaurant.', { restaurant_id: restaurant.id });
      }
      refuseOtherCity(restaurant as { name: string; city: string }, fresh);
      const replaced = change.replaces_dish_id?.trim().toUpperCase();
      if (replaced && !inCart(replaced)) {
        throw new ToolError('NOT_IN_CART', `${replaced.slice(0, 20)} is not in the cart, so it cannot be swapped.`,
          'Call view_cart to see what is.', {}, 404);
      }
      const swapped = replaced ? inCart(replaced) : undefined;
      const quantity = change.quantity ?? swapped?.quantity ?? 1;
      const staying = existing.filter((row) => row.dish_id !== replaced);
      if (staying.length && locked.restaurant_id !== restaurant.id) {
        if (!change.replace_cart) {
          const [current] = await q.query('select name from restaurants where id = $1', [locked.restaurant_id]);
          throw new ToolError('DIFFERENT_RESTAURANT', `The cart has dishes from ${current.name}. One order can only come from one restaurant.`,
            'Ask the user first. To empty the cart and start with this dish, call add_to_cart again with replace_cart true.');
        }
        await q.query('delete from cart_items where user_id = $1', [user.id]);
      } else if (replaced) {
        await q.query('delete from cart_items where user_id = $1 and dish_id = $2', [user.id, replaced]);
      }
      const line = locked.restaurant_id === restaurant.id && dish.id !== replaced ? inCart(dish.id) : undefined;
      const kept = line?.quantity ?? 0;
      const next = mode === 'add' ? kept + quantity : quantity;
      if (next > MAX_QUANTITY) {
        throw new ToolError('BAD_QUANTITY', `That would make ${next} of ${dish.name}. The limit is ${MAX_QUANTITY}.`,
          'Ask the user for a smaller quantity.', {}, 400);
      }
      await q.query(
        `insert into cart_items (user_id, dish_id, quantity, added_by) values ($1, $2, $3, $4::jsonb)
         on conflict (user_id, dish_id) do update set quantity = excluded.quantity, added_by = excluded.added_by`,
        [user.id, dish.id, next, JSON.stringify(nextShares((line ?? swapped)?.added_by ?? [], next, change.added_by, quantity))]);
      await q.query('update carts set restaurant_id = $2 where user_id = $1', [user.id, restaurant.id]);
    }
    await q.query(
      `update carts set version = version + 1,
         restaurant_id = case when exists (select 1 from cart_items where user_id = $1) then restaurant_id end
       where user_id = $1`, [user.id]);
    const cart = await readCart(q, fresh);
    return {
      ...cartView(fresh, cart),
      message: 'Cart updated. Any earlier confirmation_id is no longer valid. Call preview_order before ordering.',
    };
  });
}

/** Takes out what the user may no longer eat, after a new allergy or a stricter diet. Returns the names. */
export async function dropBlocked(user: Profile): Promise<string[]> {
  return (await db()).tx(async (q) => {
    await lockCart(q, user.id);
    const { blocked } = await readCart(q, await reloadUser(q, user.id));
    if (!blocked.length) return [];
    await q.query('delete from cart_items where user_id = $1 and dish_id = any($2)', [user.id, blocked.map((b) => b.line.dish_id)]);
    await q.query(
      `update carts set version = version + 1,
         restaurant_id = case when exists (select 1 from cart_items where user_id = $1) then restaurant_id end
       where user_id = $1`, [user.id]);
    return blocked.map((b) => b.line.name);
  });
}

export async function clearCart(user: Profile) {
  await (await db()).tx(async (q) => {
    await lockCart(q, user.id);
    await q.query('delete from cart_items where user_id = $1', [user.id]);
    await q.query('update carts set version = version + 1, restaurant_id = null where user_id = $1', [user.id]);
  });
  return viewCart(user);
}
