import { reloadUser } from './auth';
import { cartView, lockCart, readCart, refuseOtherCity } from './cart';
import { db, type Queryable, type Row } from './db';
import { ToolError } from './errors';
import { etaMinutes } from './geo';
import { acknowledgementReasons, type Profile } from './policy';
import { randomId, shortCode } from './secrets';
import type { Share } from './split';

export const CONFIRMATION_MINUTES = 10;
export const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type OrderStatus = (typeof STATUSES)[number] | 'CANCELLED';
const CANCELLABLE: OrderStatus[] = ['PLACED', 'ACCEPTED'];

// The simulator: a restaurant accepts after 15 seconds and starts cooking
// after a minute. From then on one minute of real life takes two seconds.
const ACCEPT_AFTER = 15;
const PREPARE_AFTER = 60;
const SECONDS_PER_MINUTE = 2;
const LONGEST_TRIP = 60;

const PREVIEW_AGAIN = 'Call preview_order, show the user the new total, and wait for their yes.';

export async function previewOrder(user: Profile, limits: { max_total?: number } = {}) {
  return (await db()).tx(async (q) => {
    await lockCart(q, user.id);
    const fresh = await reloadUser(q, user.id);
    const cart = await readCart(q, fresh);
    if (!cart.lines.length || !cart.restaurant) {
      throw new ToolError('CART_EMPTY', 'The cart is empty, so there is nothing to order.', 'Call add_to_cart first.');
    }
    if (!cart.restaurant.is_open) {
      throw new ToolError('RESTAURANT_CLOSED', `${cart.restaurant.name} is closed and cannot take orders.`,
        'Search for another restaurant.');
    }
    refuseBlockedLines(cart.blocked);
    refuseOtherCity(cart.restaurant, fresh);
    if (limits.max_total !== undefined && cart.total > limits.max_total) {
      throw new ToolError('OVER_MAX_TOTAL', `The total is ₹${cart.total}, above the limit of ₹${limits.max_total} for this order.`,
        'Change the cart, or ask the user whether the higher total is fine and preview without max_total.', { total: cart.total });
    }

    const reasons = acknowledgementReasons(cart.total, fresh.budget);
    // Previewing an unchanged order again gives the same id, so that a yes to
    // the first preview is still a yes to the second.
    const [same] = await q.query(
      `update confirmations set expires_at = now() + make_interval(mins => $6)
       where user_id = $1 and status = 'ACTIVE' and expires_at > now() and cart_version = $2
         and profile_version = $3 and total = $4 and lines = $5::jsonb
       returning id, expires_at`,
      [user.id, cart.version, fresh.profile_version, cart.total, JSON.stringify(cart.lines), CONFIRMATION_MINUTES]);
    if (!same) await q.query(`update confirmations set status = 'SUPERSEDED' where user_id = $1 and status = 'ACTIVE'`, [user.id]);
    const [saved] = same ? [same] : await q.query(
      `insert into confirmations (id, user_id, cart_version, profile_version, restaurant_id, address, lines,
         total, eta_minutes, travel_minutes, ack_reasons, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, now() + make_interval(mins => $12))
       returning id, expires_at`,
      [randomId('cnf_', 16), user.id, cart.version, fresh.profile_version, cart.restaurant.id, fresh.address,
        JSON.stringify(cart.lines), cart.total, etaMinutes(cart.prep, cart.travel), cart.travel, reasons, CONFIRMATION_MINUTES]);
    return {
      confirmation_id: saved.id as string,
      expires_at: new Date(saved.expires_at).toISOString(),
      ...cartView(fresh, cart),
      second_yes_reasons: reasons,
      message: reasons.length
        ? `Nothing is ordered yet. Show this to the user and say plainly that ${reasons.join(' and ')}. After their yes, call place_order. It will ask for one more yes.`
        : 'Nothing is ordered yet. Show this to the user. Call place_order with the confirmation_id only after they say yes.',
    };
  });
}

function refuseBlockedLines(blocked: { line: { name: string; dish_id: string }; blocks: { code: string; reason: string }[] }[]) {
  if (!blocked.length) return;
  throw new ToolError(blocked[0].blocks[0].code,
    blocked.map((b) => `${b.line.name} ${b.blocks.map((x) => x.reason).join('; it ')}.`).join(' '),
    'Remove it with add_to_cart and mode "remove", then preview again.',
    { dish_ids: blocked.map((b) => b.line.dish_id) }, 422);
}

/**
 * The only code path that creates an order. The caller sends an id and, for a
 * high total, a code. Items, prices, address and user all come from the server.
 */
export async function placeOrder(user: Profile, input: { confirmation_id: string; acknowledgement_code?: string }) {
  const id = input.confirmation_id.trim();
  const outcome = await (await db()).tx(async (q): Promise<Row | ToolError> => {
    const locked = await lockCart(q, user.id);
    const [quote] = await q.query(
      `select *, expires_at <= now() as expired from confirmations where id = $1 and user_id = $2 for update`,
      [id, user.id]);
    if (!quote) {
      return new ToolError('CONFIRMATION_NOT_FOUND', 'This confirmation_id is not valid. No order was placed.', PREVIEW_AGAIN, {}, 404);
    }
    if (quote.status === 'CONSUMED') {
      const [order] = await q.query('select id from orders where confirmation_id = $1', [id]);
      return new ToolError('CONFIRMATION_ALREADY_USED', `This confirmation_id already placed order ${order.id}. No second order was placed.`,
        'Call track_order to follow it. For another order, start with preview_order.', { order_id: order.id });
    }
    if (quote.status === 'SUPERSEDED') {
      return new ToolError('CONFIRMATION_SUPERSEDED', 'A newer preview replaced this confirmation_id. No order was placed.',
        'Use the confirmation_id from the latest preview_order.');
    }
    if (quote.status === 'INVALIDATED') {
      return new ToolError('CONFIRMATION_INVALID', 'This confirmation_id was cancelled by an earlier problem. No order was placed.', PREVIEW_AGAIN);
    }
    if (quote.expired) {
      return new ToolError('CONFIRMATION_EXPIRED', `This confirmation_id is older than ${CONFIRMATION_MINUTES} minutes. No order was placed.`, PREVIEW_AGAIN);
    }

    // From here on a mismatch kills the quote for good. The error is returned,
    // not thrown, so that this update is committed.
    const invalidate = async (error: ToolError) => {
      await q.query(`update confirmations set status = 'INVALIDATED' where id = $1`, [id]);
      return error;
    };
    const fresh = await reloadUser(q, user.id);
    const cart = await readCart(q, fresh);
    if (locked.version !== quote.cart_version) {
      return invalidate(new ToolError('CART_CHANGED', 'The cart changed after the preview. No order was placed.', PREVIEW_AGAIN));
    }
    if (fresh.profile_version !== quote.profile_version) {
      return invalidate(new ToolError('PROFILE_CHANGED', 'The address, diet, allergies or budget changed after the preview. No order was placed.', PREVIEW_AGAIN));
    }
    if (!cart.restaurant?.is_open) {
      return invalidate(new ToolError('RESTAURANT_CLOSED', 'The restaurant closed after the preview. No order was placed.', 'Search for another restaurant.'));
    }
    try {
      refuseBlockedLines(cart.blocked);
    } catch (error) {
      return invalidate(error as ToolError);
    }
    if (cart.total !== quote.total) {
      return invalidate(new ToolError('PRICE_CHANGED', `The total changed from ₹${quote.total} to ₹${cart.total}. No order was placed.`, PREVIEW_AGAIN));
    }

    const reasons = quote.ack_reasons as string[];
    if (reasons.length) {
      const given = input.acknowledgement_code?.trim().toUpperCase();
      if (!given || given !== quote.ack_code) {
        const code = quote.ack_code ?? shortCode(6);
        await q.query('update confirmations set ack_code = $2 where id = $1', [id, code]);
        const portions = (quote.lines as { quantity: number }[]).reduce((sum, line) => sum + line.quantity, 0);
        const cheaper = user.budget !== null && quote.total > user.budget
          ? `, or change the cart to fit the budget: at most ₹${Math.floor(user.budget / portions)} for each of the ${portions}` : '';
        return new ToolError('ACK_REQUIRED', `No order was placed yet, because ${reasons.join(' and ')}.`,
          'Tell the user this and ask again. Only after a second yes, call place_order with the same confirmation_id and this acknowledgement_code. '
          + `Anything they agreed to before this message is not that yes. If they cannot answer now, order nothing${cheaper}.`,
          { acknowledgement_code: code, total: quote.total, reasons });
      }
    }

    const used = await q.query(
      `update confirmations set status = 'CONSUMED'
       where id = $1 and user_id = $2 and status = 'ACTIVE' and expires_at > now() returning id`,
      [id, user.id]);
    if (!used.length) {
      return new ToolError('CONFIRMATION_EXPIRED', 'This confirmation_id is no longer valid. No order was placed.', PREVIEW_AGAIN);
    }
    const orderId = `TG-${shortCode(8)}`;
    await q.query(
      `insert into orders (id, user_id, confirmation_id, restaurant_id, restaurant_name, address, lines, total, eta_minutes)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
      [orderId, user.id, id, cart.restaurant.id, cart.restaurant.name, quote.address,
        JSON.stringify(quote.lines), quote.total, quote.eta_minutes]);
    const cooked = PREPARE_AFTER + cart.prep * SECONDS_PER_MINUTE;
    const arrived = cooked + Math.min(cart.travel ?? LONGEST_TRIP, LONGEST_TRIP) * SECONDS_PER_MINUTE;
    await q.query(
      `insert into order_events (order_id, status, at)
       select $1, status, now() + make_interval(secs => seconds)
       from unnest($2::text[], $3::float8[]) as t(status, seconds)`,
      [orderId, [...STATUSES], [0, ACCEPT_AFTER, PREPARE_AFTER, cooked, arrived]]);
    await q.query('delete from cart_items where user_id = $1', [user.id]);
    await q.query('update carts set version = version + 1, restaurant_id = null where user_id = $1', [user.id]);
    return readOrder(q, user.id, orderId);
  });
  if (outcome instanceof ToolError) throw outcome;
  return { ...outcome, message: `Order placed. Use track_order to follow it. It can be cancelled until the kitchen starts, in about ${PREPARE_AFTER} seconds.` };
}

async function readOrder(q: Queryable, userId: string, orderId?: string) {
  const [order] = await q.query(
    `select * from orders where user_id = $1 and ($2::text is null or id = $2) order by placed_at desc limit 1`,
    [userId, orderId ?? null]);
  if (!order) {
    throw new ToolError('ORDER_NOT_FOUND', orderId ? `You have no order with id ${orderId.slice(0, 20)}.` : 'You have no orders yet.',
      'Check the order_id returned by place_order.', {}, 404);
  }
  const events = await q.query(
    `select status, at, at <= clock_timestamp() as done from order_events where order_id = $1
     order by at, array_position(array['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED'], status)`,
    [order.id]);
  const done = events.filter((e) => e.done);
  const status = (done.at(-1)?.status ?? 'PLACED') as OrderStatus;
  const upcoming = events.find((e) => !e.done);
  return {
    order_id: order.id as string,
    status,
    restaurant: order.restaurant_name as string,
    restaurant_id: order.restaurant_id as string,
    items: order.lines as { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; added_by: Share[] }[],
    total: order.total as number,
    currency: 'INR',
    delivery_address: order.address as string,
    eta_minutes: order.eta_minutes as number | null,
    placed_at: new Date(order.placed_at).toISOString(),
    can_cancel: CANCELLABLE.includes(status),
    timeline: done.map((e) => ({ status: e.status as OrderStatus, at: new Date(e.at).toISOString() })),
    next_status: upcoming ? { status: upcoming.status as OrderStatus, at: new Date(upcoming.at).toISOString() } : null,
  };
}
export type OrderView = Awaited<ReturnType<typeof readOrder>>;

const cleanOrderId = (id?: string) => id?.trim().toUpperCase() || undefined;

export async function trackOrder(user: Profile, orderId?: string): Promise<OrderView> {
  return readOrder(await db(), user.id, cleanOrderId(orderId));
}

export async function listOrders(user: Profile, limit = 10): Promise<OrderView[]> {
  const database = await db();
  const rows = await database.query(
    'select id from orders where user_id = $1 order by placed_at desc limit $2', [user.id, limit]);
  return Promise.all(rows.map((row) => readOrder(database, user.id, row.id)));
}

export async function cancelOrder(user: Profile, orderId: string) {
  const id = cleanOrderId(orderId);
  return (await db()).tx(async (q) => {
    await q.query('select id from orders where id = $1 and user_id = $2 for update', [id ?? '', user.id]);
    const order = await readOrder(q, user.id, id ?? '');
    if (order.status === 'CANCELLED') {
      throw new ToolError('ALREADY_CANCELLED', `Order ${order.order_id} is already cancelled.`, 'Nothing more to do.');
    }
    if (!order.can_cancel) {
      throw new ToolError('TOO_LATE_TO_CANCEL', `Order ${order.order_id} is ${order.status} and can no longer be cancelled.`,
        'Tell the user. Call track_order to follow it.', { status: order.status });
    }
    await q.query('delete from order_events where order_id = $1 and at > clock_timestamp()', [order.order_id]);
    await q.query(`insert into order_events (order_id, status, at) values ($1, 'CANCELLED', clock_timestamp())`, [order.order_id]);
    await q.query('update orders set cancelled_at = clock_timestamp() where id = $1', [order.order_id]);
    return { ...(await readOrder(q, user.id, order.order_id)), message: 'The order is cancelled.' };
  });
}

/** What this user orders most, for "the usual". */
export async function usualOrders(user: Profile) {
  return (await db()).query<{ dish_id: string; name: string; restaurant_id: string; restaurant: string; times: number; last_quantity: number }>(
    `select line->>'dish_id' as dish_id, max(line->>'name') as name, o.restaurant_id, max(o.restaurant_name) as restaurant,
       count(*)::int as times, (array_agg((line->>'quantity')::int order by o.placed_at desc))[1] as last_quantity
     from orders o cross join jsonb_array_elements(o.lines) as line
     where o.user_id = $1 and o.cancelled_at is null
       and (line->>'quantity')::int > (select coalesce(sum((s->>'quantity')::int), 0) from jsonb_array_elements(line->'added_by') s)
     group by line->>'dish_id', o.restaurant_id
     order by times desc, max(o.placed_at) desc limit 5`, [user.id]);
}
