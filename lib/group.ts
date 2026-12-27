import { reloadUser } from './auth';
import { changeCart, viewCart } from './cart';
import { getMenu } from './catalog';
import { db } from './db';
import { ToolError } from './errors';
import { trackOrder, type OrderView } from './orders';
import type { Profile } from './policy';
import { shortCode } from './secrets';
import { splitBill } from './split';

const HOURS = 3;
const hostName = (host: Profile) => (host.kind === 'member' ? host.name : 'Your friend');

/** A link belongs to one order. Once that order is placed, a new cart needs a new link. */
const ORDER_OF_LINK = `(select o.id from orders o where o.user_id = g.user_id and o.placed_at > g.created_at
  order by o.placed_at limit 1)`;

export async function activeGroup(host: Profile): Promise<string | null> {
  const [link] = await (await db()).query(
    `select code from group_links g where user_id = $1 and expires_at > now() and ${ORDER_OF_LINK} is null
     order by created_at desc limit 1`, [host.id]);
  return link?.code ?? null;
}

export async function createGroup(host: Profile): Promise<string> {
  const open = await activeGroup(host);
  if (open) return open;
  const code = shortCode(10);
  await (await db()).query(
    'insert into group_links (code, user_id, expires_at) values ($1, $2, now() + make_interval(hours => $3))',
    [code, host.id, HOURS]);
  return code;
}

async function openLink(code: string): Promise<{ host: Profile; order: OrderView | null }> {
  const database = await db();
  const [link] = await database.query(
    `select user_id, ${ORDER_OF_LINK} as order_id from group_links g where code = $1 and expires_at > now()`,
    [code.toUpperCase()]);
  if (!link) throw new ToolError('LINK_EXPIRED', 'This group link does not work any more.', 'Ask your friend for a new one.', {}, 404);
  const host = await reloadUser(database, link.user_id);
  return { host, order: link.order_id ? await trackOrder(host, link.order_id) : null };
}

/** What a friend with the link sees: the menu, the shared cart and the order, not the address, budget or allergies. */
export async function viewGroup(code: string) {
  const { host, order } = await openLink(code);
  const name = hostName(host);
  if (order) {
    const { status, timeline, next_status, total } = order;
    return {
      host: name, restaurant: { name: order.restaurant, is_open: true }, dishes: [],
      items: order.items.map(({ name, quantity }) => ({ name, quantity })),
      split: splitBill(name, order.items), total, order: { status, timeline, next_status },
    };
  }
  const cart = await viewCart(host);
  const menu = cart.restaurant ? await getMenu(host, cart.restaurant.restaurant_id) : null;
  return {
    host: name,
    restaurant: menu && { name: menu.restaurant.name, is_open: menu.restaurant.is_open },
    dishes: menu?.dishes.map(({ over_budget, ...dish }) => dish) ?? [],
    items: cart.items.map(({ name, quantity }) => ({ name, quantity })),
    split: splitBill(name, cart.items),
    total: cart.total,
    order: null,
  };
}

/** A friend can add dishes. Only the host can remove them, preview or order. */
export async function addToGroup(code: string, name: string, dishId: string) {
  const { host, order } = await openLink(code);
  if (order) throw new ToolError('ALREADY_ORDERED', 'This order is already placed.', 'Ask your friend for a new link.');
  const cart = await viewCart(host);
  if (!cart.restaurant) {
    throw new ToolError('NO_RESTAURANT', `${hostName(host)} has not picked a restaurant yet.`, 'Try again in a moment.');
  }
  try {
    await changeCart(host, { dish_id: dishId, restaurant_id: cart.restaurant.restaurant_id, added_by: name });
  } catch (error) {
    // The reason would tell a friend what the host cannot eat.
    if (error instanceof ToolError && error.code.endsWith('_BLOCKED')) {
      throw new ToolError('NOT_AVAILABLE', 'That dish cannot be added to this order.', 'Pick one from the list.', {}, 422);
    }
    throw error;
  }
  return viewGroup(code);
}
