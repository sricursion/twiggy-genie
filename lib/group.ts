import { reloadUser } from './auth';
import { changeCart, viewCart } from './cart';
import { getMenu } from './catalog';
import { db } from './db';
import { ToolError } from './errors';
import type { Profile } from './policy';
import { shortCode } from './secrets';

const HOURS = 3;
const hostName = (host: Profile) => (host.kind === 'member' ? host.name : 'Your friend');

export async function createGroup(host: Profile): Promise<string> {
  const code = shortCode(10);
  await (await db()).query(
    'insert into group_links (code, user_id, expires_at) values ($1, $2, now() + make_interval(hours => $3))',
    [code, host.id, HOURS]);
  return code;
}

async function hostOf(code: string): Promise<Profile> {
  const database = await db();
  const [row] = await database.query(
    'select user_id from group_links where code = $1 and expires_at > now()', [code.toUpperCase()]);
  if (!row) throw new ToolError('LINK_EXPIRED', 'This group link does not work any more.', 'Ask your friend for a new one.', {}, 404);
  return reloadUser(database, row.user_id);
}

/** What a friend with the link sees: the menu and the shared cart, not the address, budget or allergies. */
export async function viewGroup(code: string) {
  const host = await hostOf(code);
  const cart = await viewCart(host);
  const menu = cart.restaurant ? await getMenu(host, cart.restaurant.restaurant_id) : null;
  return {
    host: hostName(host),
    restaurant: menu && { name: menu.restaurant.name, cuisine: menu.restaurant.cuisine, is_open: menu.restaurant.is_open },
    dishes: menu?.dishes.map(({ over_budget, ...dish }) => dish) ?? [],
    items: cart.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, line_total: i.line_total, added_by: i.added_by })),
    total: cart.total,
  };
}

/** A friend can add dishes. Only the host can remove them, preview or order. */
export async function addToGroup(code: string, name: string, dishId: string) {
  const host = await hostOf(code);
  const cart = await viewCart(host);
  if (!cart.restaurant) {
    throw new ToolError('NO_RESTAURANT', `${hostName(host)} has not picked a restaurant yet.`, 'Try again in a moment.');
  }
  await changeCart(host, { dish_id: dishId, restaurant_id: cart.restaurant.restaurant_id, added_by: name });
  return viewGroup(code);
}
