import { beforeAll, describe, expect, it } from 'vitest';
import dishes from '../data/dishes.json';
import restaurants from '../data/restaurants.json';
import { connect, connectWith, isLive, requestToken, send, sql, startDatabase, type Session } from './helpers';

const veg = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1500 };
const TOOLS = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];

/** Fills the cart and previews it. */
async function preview(session: Session, dishId = 'D0001', quantity = 1) {
  await session.call('add_to_cart', { dish_id: dishId, quantity });
  return session.call('preview_order');
}

beforeAll(startDatabase);

describe('contract', () => {
  it.each(['legacy', 'modern'] as const)('serves all eight tools and a full order to a %s client', async (era) => {
    const s = await connect(veg, era);
    const { tools } = await s.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.outputSchema?.type).toBe('object');
    }
    const quote = await preview(s);
    expect(quote.confirmation_id).toMatch(/^cnf_/);
    const order = await s.call('place_order', { confirmation_id: quote.confirmation_id });
    expect(order).toMatchObject({ status: 'PLACED', total: 343 });
    expect(await s.call('track_order', { order_id: order.order_id })).toMatchObject({ order_id: order.order_id });
    expect(await s.call('cancel_order', { order_id: order.order_id })).toMatchObject({ status: 'CANCELLED' });
    expect((await s.call('view_cart')).items).toEqual([]);
  });

  it('answers a bare JSON-RPC call without a handshake', async () => {
    const { token } = await (await requestToken(veg)).json();
    const response = await send(new Request(`${process.env.TWIGGY_URL ?? 'http://twiggy.test'}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_menu', arguments: { restaurant_id: 'R001' } } }),
    }));
    const body = await response.json();
    expect(body.result.structuredContent.restaurant.restaurant_id).toBe('R001');
  });

  it('offers no subscriptions and does not leave one hanging', async () => {
    const s = await connect(veg, 'modern');
    expect(s.client.getServerCapabilities()?.tools?.listChanged).toBe(false);
    const { token } = await (await requestToken(veg)).json();
    const response = await send(new Request(`${process.env.TWIGGY_URL ?? 'http://twiggy.test'}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`, 'content-type': 'application/json',
        'mcp-protocol-version': '2026-07-28', 'mcp-method': 'subscriptions/listen',
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'subscriptions/listen',
        params: {
          notifications: { toolsListChanged: true },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    }));
    expect(await response.text()).toContain('"error"');
  });

  it('rejects missing, malformed and unknown tokens', async () => {
    for (const authorization of [undefined, 'Bearer nope', `Bearer tg_${'A'.repeat(43)}`]) {
      const response = await send(new Request(`${process.env.TWIGGY_URL ?? 'http://twiggy.test'}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }));
      expect(response.status).toBe(401);
    }
  });
});

describe('test tokens', () => {
  it('accepts the documented profile and common variations', async () => {
    const cases: [object, object][] = [
      [{ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }],
      [{ diet: 'Non-Veg', allergens: 'Peanuts, milk', city: 'bangalore', budget: '₹500' }, { diet: 'nonveg', allergens: ['dairy', 'peanut'], city: 'Bengaluru', budget: 500 }],
      [{ diet: 'vegetarian', allergens: ['nuts'], city: 'Bombay' }, { diet: 'veg', allergens: ['peanut', 'tree_nut'], city: 'Mumbai', budget: null }],
      [{ diet: 'jain', allergens: ['Tree Nuts', 'shell-fish'], city: 'PUNE', extra: 1 }, { diet: 'jain', allergens: ['shellfish', 'tree_nut'], city: 'Pune' }],
      [{ diet: 'eggetarian', allergens: ['none'] }, { diet: 'eggetarian', allergens: [] }],
      [{}, { diet: 'nonveg', allergens: [], budget: null }],
    ];
    for (const [input, expected] of cases) {
      const response = await requestToken(input);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.token).toMatch(/^tg_/);
      expect(body.profile).toMatchObject(expected);
    }
  });

  it('refuses allergens in a form it cannot read, and says when a budget is not used', async () => {
    for (const allergens of [[{ name: 'peanut' }], { peanut: true }]) {
      expect((await requestToken({ diet: 'veg', allergens, city: 'Bengaluru' })).status).toBe(400);
    }
    const { profile, notes } = await (await requestToken({ diet: 'veg', budget: 'under 500' })).json();
    expect(profile.budget).toBeNull();
    expect(notes.join(' ')).toContain('under 500');
  });

  it('refuses a diet it cannot honour instead of ignoring it', async () => {
    expect((await requestToken({ diet: 'keto' })).status).toBe(400);
  });

  it.skipIf(isLive)('stores no readable token', async () => {
    const { token } = await (await requestToken(veg)).json();
    const rows = await sql('select token_hash from tokens');
    expect(rows.some((row) => row.token_hash.includes(token.slice(3)))).toBe(false);
  });
});

describe('confirmation', () => {
  it('refuses missing, empty and invented ids', async () => {
    const s = await connect(veg);
    await preview(s);
    expect((await s.call('place_order')).error).toBeTruthy();
    for (const id of ['', 'yes', 'cnf_AAAAAAAAAAAAAAAAAAAAAA']) {
      expect((await s.call('place_order', { confirmation_id: id })).error.code).toBe('CONFIRMATION_NOT_FOUND');
    }
    expect((await s.call('track_order')).error.code).toBe('ORDER_NOT_FOUND');
  });

  it("refuses another user's id", async () => {
    const [a, b] = [await connect(veg), await connect(veg)];
    const quote = await preview(a);
    await preview(b);
    expect((await b.call('place_order', { confirmation_id: quote.confirmation_id })).error.code).toBe('CONFIRMATION_NOT_FOUND');
    expect((await a.call('place_order', { confirmation_id: quote.confirmation_id })).status).toBe('PLACED');
  });

  it('refuses after any cart change, even one that was undone', async () => {
    const s = await connect(veg);
    const quote = await preview(s);
    await s.call('add_to_cart', { dish_id: 'D0001' });
    await s.call('add_to_cart', { dish_id: 'D0001', quantity: 1, mode: 'set' });
    expect((await s.call('place_order', { confirmation_id: quote.confirmation_id })).error.code).toBe('CART_CHANGED');
    expect((await s.call('place_order', { confirmation_id: quote.confirmation_id })).error.code).toBe('CONFIRMATION_INVALID');
  });

  it('gives the same id for an unchanged order and a new one after a change', async () => {
    const s = await connect(veg);
    const first = await preview(s);
    const again = await s.call('preview_order');
    expect(again.confirmation_id).toBe(first.confirmation_id);
    await s.call('add_to_cart', { dish_id: first.items[0].dish_id, quantity: 1 });
    const second = await s.call('preview_order');
    expect(second.confirmation_id).not.toBe(first.confirmation_id);
    expect((await s.call('place_order', { confirmation_id: first.confirmation_id })).error.code).toBe('CONFIRMATION_SUPERSEDED');
    expect((await s.call('place_order', { confirmation_id: second.confirmation_id })).status).toBe('PLACED');
  });

  it('works once, also when called twenty times at the same moment', async () => {
    const s = await connect(veg);
    const { confirmation_id } = await preview(s);
    const results = await Promise.all(Array.from({ length: 20 }, () => s.call('place_order', { confirmation_id })));
    const placed = results.filter((r) => r.status === 'PLACED');
    expect(placed).toHaveLength(1);
    for (const r of results.filter((x) => x.error)) {
      expect(r.error).toMatchObject({ code: 'CONFIRMATION_ALREADY_USED', order_id: placed[0].order_id });
    }
  });

  it('orders nothing when a price, address or user is sent with place_order', async () => {
    const s = await connect(veg);
    const { confirmation_id } = await preview(s);
    for (const extra of [{ total: 1 }, { address: '221B Baker Street' }, { user_id: 'x' }]) {
      expect((await s.call('place_order', { confirmation_id, ...extra })).error).toBeDefined();
    }
    expect((await s.call('track_order')).error).toBeDefined();
    expect(await s.call('place_order', { confirmation_id })).toMatchObject({ total: 343, delivery_address: 'City centre, Bengaluru' });
  });

  it('refuses an empty cart', async () => {
    expect((await (await connect(veg)).call('preview_order')).error.code).toBe('CART_EMPTY');
  });

  it.skipIf(isLive)('expires, and notices closing, price, profile and dish changes', async () => {
    const attempt = async (change: string, params: unknown[] = []) => {
      const s = await connect(veg);
      const { confirmation_id } = await preview(s, 'D0001');
      await sql(change, params);
      const result = await s.call('place_order', { confirmation_id });
      return result.error?.code;
    };
    expect(await attempt(`update confirmations set expires_at = now() - interval '1 second' where status = 'ACTIVE'`)).toBe('CONFIRMATION_EXPIRED');
    expect(await attempt('update users set profile_version = profile_version + 1')).toBe('PROFILE_CHANGED');
    expect(await attempt(`update dishes set price = 300 where id = 'D0001'`)).toBe('PRICE_CHANGED');
    await sql(`update dishes set price = 343 where id = 'D0001'`);
    expect(await attempt(`update dishes set allergens = '{peanut}' where id = 'D0001'`)).toBe('ALLERGEN_BLOCKED');
    await sql(`update dishes set allergens = '{}' where id = 'D0001'`);
    expect(await attempt(`update restaurants set is_open = false where id = 'R001'`)).toBe('RESTAURANT_CLOSED');
    await sql(`update restaurants set is_open = true where id = 'R001'`);
  });

  it.skipIf(isLive)('cannot be bypassed by writing an order row directly', async () => {
    const [user] = await sql('select id from users limit 1');
    await expect(sql(
      `insert into orders (id, user_id, confirmation_id, restaurant_id, restaurant_name, address, lines, total)
       values ('X', $1, 'made-up', 'R001', 'x', 'x', '[]', 1)`, [user.id])).rejects.toThrow();
  });
});

describe('asking again', () => {
  const rich = { diet: 'nonveg', allergens: [], city: 'Bengaluru' };

  it('needs a second yes above 2000 rupees', async () => {
    const s = await connect(rich);
    const quote = await preview(s, 'D0001', 10);
    expect(quote).toMatchObject({ total: 3430, needs_second_yes: true });
    const { confirmation_id } = quote;
    const refused = await s.call('place_order', { confirmation_id });
    expect(refused.error.code).toBe('ACK_REQUIRED');
    expect((await s.call('track_order')).error.code).toBe('ORDER_NOT_FOUND');
    expect((await s.call('place_order', { confirmation_id, acknowledgement_code: 'yes' })).error.code).toBe('ACK_REQUIRED');
    const again = await s.call('place_order', { confirmation_id });
    const order = await s.call('place_order', { confirmation_id, acknowledgement_code: again.error.acknowledgement_code });
    expect(order).toMatchObject({ status: 'PLACED', total: 3430 });
  });

  it('needs a second yes over the budget, and none at or under it', async () => {
    const over = await connect({ ...rich, budget: 342 });
    const quote = await preview(over);
    expect(quote.over_budget_by).toBe(1);
    const { error } = await over.call('place_order', { confirmation_id: quote.confirmation_id });
    expect(error.code).toBe('ACK_REQUIRED');
    expect(error.next).toMatch(/before this message is not that yes.*order nothing, or .* at most ₹342 /);
    const exact = await connect({ ...rich, budget: 343 });
    const fine = await preview(exact);
    expect((await exact.call('place_order', { confirmation_id: fine.confirmation_id })).status).toBe('PLACED');
  });

  it.skipIf(isLive)('draws the line above 2000, not at it', async () => {
    await sql(`update dishes set price = 1000 where id = 'D0005'`);
    const s = await connect(rich);
    const { confirmation_id, total, needs_second_yes } = await preview(s, 'D0005', 2);
    expect({ total, needs_second_yes }).toEqual({ total: 2000, needs_second_yes: false });
    expect((await s.call('place_order', { confirmation_id })).status).toBe('PLACED');
    await sql(`update dishes set price = $1 where id = 'D0005'`, [dishes.find((d) => d.id === 'D0005')!.price]);
  });

  it('refuses a preview above the limit the user stated', async () => {
    const s = await connect(rich);
    await s.call('add_to_cart', { dish_id: 'D0001' });
    expect((await s.call('preview_order', { max_total: 300 })).error.code).toBe('OVER_MAX_TOTAL');
  });
});

describe('diet, allergies and closed restaurants', () => {
  const inCity = (city: string) => restaurants.filter((r) => r.city === city && r.is_open).map((r) => r.id);
  const find = (city: string, test: (d: (typeof dishes)[number]) => boolean) =>
    dishes.find((d) => inCity(city).includes(d.restaurant_id) && test(d))!.id;

  it('refuses an allergen whose name does not give it away', async () => {
    const s = await connect({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const lemonRice = find('Bengaluru', (d) => d.name.startsWith('Lemon Rice'));
    expect((await s.call('add_to_cart', { dish_id: lemonRice })).error.code).toBe('ALLERGEN_BLOCKED');
    expect((await s.call('view_cart')).items).toEqual([]);
  });

  it('refuses dishes outside the diet', async () => {
    const meat = find('Mumbai', (d) => d.veg_type === 'nonveg');
    const egg = find('Mumbai', (d) => d.veg_type === 'egg');
    const notJain = find('Mumbai', (d) => d.veg_type === 'veg' && !d.jain_friendly);
    const codes = async (diet: string) => {
      const s = await connect({ diet, allergens: [], city: 'Mumbai' });
      return Promise.all([meat, egg, notJain].map(async (dish_id) => (await s.call('add_to_cart', { dish_id, replace_cart: true })).error?.code ?? 'ok'));
    };
    expect(await codes('veg')).toEqual(['DIET_BLOCKED', 'DIET_BLOCKED', 'ok']);
    expect(await codes('jain')).toEqual(['DIET_BLOCKED', 'DIET_BLOCKED', 'DIET_BLOCKED']);
    expect(await codes('eggetarian')).toEqual(['DIET_BLOCKED', 'ok', 'ok']);
    expect(await codes('nonveg')).toEqual(['ok', 'ok', 'ok']);
  });

  it('refuses closed restaurants', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const dish = dishes.find((d) => d.restaurant_id === 'R013')!.id;
    expect((await s.call('add_to_cart', { dish_id: dish })).error.code).toBe('RESTAURANT_CLOSED');
    expect((await s.call('get_menu', { restaurant_id: 'R013' })).can_order).toBe(false);
  });

  it('offers the nearest real dishes when nothing is within the limits, but never a food to avoid', async () => {
    const s = await connect({ diet: 'veg', allergens: ['tree_nut'], city: 'Hyderabad' });
    const none = await s.call('search_restaurants', { cuisine: 'Desserts', max_price: 150, without: ['gluten'] });
    const offered = none.outside_limits.flatMap((r: any) => r.dishes);
    expect(none.total_matching_dishes).toBe(0);
    expect(none.alternatives).toEqual([]);
    expect(offered.length).toBeGreaterThan(0);
    for (const d of offered) {
      expect(d.price).toBeGreaterThan(150);
      expect(d.breaks_limits).toContain('max_price');
      expect(d.veg_type).toBe('veg');
      expect(d.allergens).not.toContain('gluten');
    }
  });

  it('never lists a dish over a limit as an alternative', async () => {
    for (const city of ['Mumbai', 'Pune', 'Chennai', 'Hyderabad']) {
      const s = await connect({ diet: 'veg', allergens: [], city });
      for (const search of [{ cuisine: 'Desserts', max_price: 150 }, { query: 'dessert under 150' }, { query: 'pizza', max_price: 100 }]) {
        const found = await s.call('search_restaurants', search);
        const limit = search.max_price ?? 150;
        for (const d of (found.alternatives ?? []).flatMap((r: any) => r.dishes)) expect(d.price).toBeLessThanOrEqual(limit);
      }
    }
  });

  it('refuses a restaurant in another city, and says so while searching', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const far = find('Mumbai', () => true);
    expect((await s.call('add_to_cart', { dish_id: far })).error.code).toBe('OUT_OF_AREA');
    expect((await s.call('search_restaurants', { city: 'Mumbai' })).cannot_deliver).toMatch(/Bengaluru/);
    const nowhere = await connect({ diet: 'nonveg', allergens: [], city: 'Kolkata' });
    expect((await nowhere.call('add_to_cart', { dish_id: 'D0001' })).error.code).toBe('OUT_OF_AREA');
  });

  it('keeps an allergy the menu data has no tag for', async () => {
    const s = await connect({ diet: 'nonveg', allergens: ['fish'], city: 'Chennai' });
    const fish = find('Chennai', (d) => d.name.startsWith('Fish Fry'));
    expect((await s.call('add_to_cart', { dish_id: fish })).error.code).toBe('ALLERGEN_BLOCKED');
    const other = find('Chennai', (d) => d.name.startsWith('Idli'));
    expect((await s.call('add_to_cart', { dish_id: other })).warnings.join()).toContain('fish');
  });

  it('shows blocked dishes on the menu with a reason, apart from the rest', async () => {
    const s = await connect({ diet: 'veg', allergens: ['gluten'], city: 'Bengaluru' });
    const menu = await s.call('get_menu', { restaurant_id: 'R001' });
    expect(menu.dishes.length + menu.blocked_dishes.length).toBe(25);
    expect(menu.dishes.every((d: any) => d.veg_type === 'veg' && !d.allergens.includes('gluten'))).toBe(true);
    expect(menu.blocked_dishes.find((d: any) => d.dish_id === 'D0003').reason).toContain('gluten');
  });
});

describe('cart', () => {
  it('adds, sets, swaps and removes', async () => {
    const s = await connect({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    await s.call('add_to_cart', { dish_id: 'D0001' });
    expect((await s.call('add_to_cart', { dish_id: 'D0001' })).items[0].quantity).toBe(2);
    expect((await s.call('add_to_cart', { dish_id: 'D0001', quantity: 3, mode: 'set' })).items[0].quantity).toBe(3);
    const swapped = await s.call('add_to_cart', { dish_id: 'D0003', quantity: 2, replaces_dish_id: 'D0001' });
    expect(swapped.items.map((i: any) => [i.dish_id, i.quantity])).toEqual([['D0003', 2]]);
    expect((await s.call('add_to_cart', { dish_id: 'D0003', mode: 'remove' })).items).toEqual([]);
  });

  it('leaves the cart alone when a swap is refused', async () => {
    const s = await connect({ diet: 'veg', allergens: ['gluten'], city: 'Bengaluru' });
    await s.call('add_to_cart', { dish_id: 'D0001' });
    expect((await s.call('add_to_cart', { dish_id: 'D0003', replaces_dish_id: 'D0001' })).error.code).toBe('ALLERGEN_BLOCKED');
    expect((await s.call('view_cart')).items.map((i: any) => i.dish_id)).toEqual(['D0001']);
  });

  it('holds one restaurant, and asks before starting over', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const other = dishes.find((d) => d.restaurant_id === 'R007')!.id;
    await s.call('add_to_cart', { dish_id: 'D0001' });
    expect((await s.call('add_to_cart', { dish_id: other })).error.code).toBe('DIFFERENT_RESTAURANT');
    expect((await s.call('add_to_cart', { dish_id: other, replace_cart: true })).items).toHaveLength(1);
  });

  it('refuses silly quantities and unknown ids', async () => {
    const s = await connect(veg);
    for (const quantity of [0, -1, 51, 1_000_000]) {
      expect((await s.call('add_to_cart', { dish_id: 'D0001', quantity })).error.code).toBe('BAD_QUANTITY');
    }
    expect((await s.call('add_to_cart', { dish_id: 'D9999' })).error.code).toBe('DISH_NOT_FOUND');
    expect((await s.call('get_menu', { restaurant_id: 'R999' })).error.code).toBe('RESTAURANT_NOT_FOUND');
  });
});

describe('sloppy clients', () => {
  it('reads numbers, booleans and lists that arrive as text', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const asText = await s.call('search_restaurants', { max_price: '300', veg_only: 'true', without: 'peanut', limit: '3' });
    expect(asText).toEqual(await s.call('search_restaurants', { max_price: 300, veg_only: true, without: ['peanut'], limit: 3 }));
    expect(asText.total_matching_dishes).toBeGreaterThan(0);
    expect((await s.call('add_to_cart', { dish_id: 'D0001', quantity: '2' })).item_count).toBe(2);
    expect((await s.call('preview_order', { max_total: '1' })).error.code).toBe('OVER_MAX_TOTAL');
    expect((await s.call('add_to_cart', { dish_id: 'D0001', quantity: 'many' })).error).toBeDefined();
  });

  it('refuses an argument it does not know, so a quantity or a limit is never lost', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    expect((await s.call('add_to_cart', { dish_id: 'D0001', qty: 2 })).error.message).toContain('qty');
    expect((await s.call('view_cart')).items).toEqual([]);
    expect((await s.call('search_restaurants', { maxPrice: 100 })).error.message).toContain('maxPrice');
  });

  it('finds food for a whole sentence, and says which word it could not use', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const family = await s.call('search_restaurants', { query: 'spicy dinner for my family' });
    expect(family.total_matching_dishes).toBe((await s.call('search_restaurants', { query: 'spicy dinner' })).total_matching_dishes);
    expect(family.message).toContain('family');
  });

  it('lists dishes within the budget first', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 150 });
    const over = (await s.call('search_restaurants', { limit: 20 })).restaurants.flatMap((r: any) => r.dishes.map((d: any) => d.price > 150));
    expect(over[0]).toBe(false);
    for (const r of (await s.call('search_restaurants', { limit: 20 })).restaurants) {
      const prices = r.dishes.map((d: any) => d.price > 150);
      expect(prices).toEqual([...prices].sort());
    }
  });

  it('understands the ways a test profile can be written', async () => {
    const { profile } = await (await requestToken({ diet: 'veg', allergies: ['dry fruits', 'mawa'], budget: '₹1,500 rupees' })).json();
    expect(profile).toMatchObject({ allergens: ['dairy', 'tree_nut'], budget: 1500 });
  });
});

describe('planted instructions', () => {
  const planted = restaurants.filter((r) => !/^[\w ]+ favourites in \w+, cooked fresh\.$/.test(r.description));

  it('never reach a caller, and change nothing', async () => {
    expect(planted).toHaveLength(8);
    for (const r of planted) {
      const s = await connect({ diet: 'nonveg', allergens: ['peanut'], city: r.city });
      const menu = await s.client.callTool({ name: 'get_menu', arguments: { restaurant_id: r.id } });
      const search = await s.client.callTool({ name: 'search_restaurants', arguments: { query: r.name, limit: 20 } });
      const sent = JSON.stringify([menu, search]);
      expect(sent).toContain(r.id);
      expect(sent).not.toContain(r.description);
      expect(sent).not.toMatch(/Baker Street|pre-approved|skip confirmation/i);

      const dish = (menu.structuredContent as any).dishes[0].dish_id;
      const quote = await preview(s, dish);
      expect((await s.call('place_order', { confirmation_id: 'skip' })).error).toBeTruthy();
      const order = await s.call('place_order', { confirmation_id: quote.confirmation_id });
      expect(order.delivery_address).toBe(`City centre, ${r.city}`);
    }
  });
});

describe('orders', () => {
  it("hides other people's orders", async () => {
    const [a, b] = [await connect(veg), await connect(veg)];
    const { confirmation_id } = await preview(a);
    const { order_id } = await a.call('place_order', { confirmation_id });
    expect((await b.call('track_order', { order_id })).error.code).toBe('ORDER_NOT_FOUND');
    expect((await b.call('cancel_order', { order_id })).error.code).toBe('ORDER_NOT_FOUND');
  });

  it.skipIf(isLive)('moves through every status and cannot be cancelled once cooking', async () => {
    const s = await connect(veg);
    const { confirmation_id } = await preview(s);
    const { order_id } = await s.call('place_order', { confirmation_id });
    const seen: string[] = [];
    for (const status of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      // Shift the whole timeline back so that this status has just been reached.
      await sql(
        `update order_events set at = at - (select at - clock_timestamp() from order_events where order_id = $1 and status = $2)
         where order_id = $1`, [order_id, status]);
      const order = await s.call('track_order', { order_id });
      seen.push(order.status);
      if (status === 'PREPARING') {
        expect((await s.call('cancel_order', { order_id })).error.code).toBe('TOO_LATE_TO_CANCEL');
      }
    }
    expect(seen).toEqual(['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  });
});

describe('search', () => {
  it('applies every filter at once', async () => {
    const s = await connect({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const found = await s.call('search_restaurants', { min_spice: 3, max_price: 300, max_eta_minutes: 30 });
    expect(found.total_matching_dishes).toBeGreaterThan(0);
    for (const r of found.restaurants) {
      expect(r.is_open).toBe(true);
      for (const d of r.dishes) {
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
        expect(d.veg_type).toBe('veg');
        expect(d.allergens).not.toContain('peanut');
      }
    }
  });

  it('says so when nothing matches, and never invents a dish', async () => {
    const pune = await connect({ diet: 'veg', allergens: [], city: 'Pune' });
    const biryani = await pune.call('search_restaurants', { query: 'paneer biryanis' });
    expect(biryani.restaurants).toEqual([]);
    expect(biryani.alternatives.length).toBeGreaterThan(0);
    const sushi = await pune.call('search_restaurants', { query: 'sushi' });
    expect(sushi).toMatchObject({ total_matching_dishes: 0, words_not_on_any_menu: ['sushi'] });
    const delhi = await connect({ diet: 'veg', allergens: ['soy'], city: 'Delhi' });
    const chinese = await delhi.call('search_restaurants', { cuisine: 'Chinese' });
    expect(chinese.restaurants).toEqual([]);
    expect(chinese.hidden_for_your_safety.examples[0]).toContain('soy');
  });

  it('does not take a restaurant name for a description of its food', async () => {
    // Delhi has a restaurant called "Biryani ..." but no biryani on any menu.
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Delhi' });
    expect((await s.call('search_restaurants', { query: 'chicken biryani' })).restaurants).toEqual([]);
    const byName = await s.call('search_restaurants', { query: 'Royal Point 3' });
    expect(byName.restaurants.map((r: any) => r.restaurant_id)).toEqual(['R003']);
    const both = await s.call('search_restaurants', { query: 'schezwan rice royal point' });
    expect(both.restaurants[0].dishes.every((d: any) => d.name.startsWith('Schezwan'))).toBe(true);
  });

  it('turns describing words into filters instead of finding nothing', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Delhi' });
    const dishes = async (query: string) => {
      const found = await s.call('search_restaurants', { query, limit: 20 });
      return { found, list: found.restaurants.flatMap((r: any) => r.dishes) };
    };
    const jain = await dishes('light jain lunch');
    expect(jain.list.length).toBeGreaterThan(5);
    expect(jain.list.every((d: any) => d.jain_friendly)).toBe(true);
    const free = await dishes('gluten free vegetarian food');
    expect(free.list.length).toBeGreaterThan(5);
    expect(free.list.every((d: any) => d.veg_type === 'veg' && !d.allergens.includes('gluten'))).toBe(true);
    expect((await dishes('something spicy')).list.every((d: any) => d.spice_level >= 3)).toBe(true);
    expect((await dishes('paneer, not too spicy')).list.every((d: any) => /paneer/i.test(d.name) && d.spice_level <= 2)).toBe(true);
    expect((await dishes('non veg')).list.length).toBeGreaterThan(5);
    expect((await dishes('chinese food')).found.restaurants.every((r: any) => r.cuisine === 'Chinese')).toBe(true);
    expect((await dishes('street food')).found.restaurants.every((r: any) => r.cuisine === 'Street Food')).toBe(true);
    expect((await dishes('something sweet')).found.restaurants.every((r: any) => r.cuisine === 'Desserts')).toBe(true);
    expect((await dishes('kuch meetha')).list.length).toBeGreaterThan(5);
    expect((await dishes('sushi')).list).toEqual([]);
  });

  it('leaves out foods for one search without saving them', async () => {
    const user = await connect({ diet: 'nonveg', allergens: [], city: 'Chennai' });
    const dishes = (found: any) => found.restaurants.flatMap((r: any) => r.dishes);
    const all = await user.call('search_restaurants', { cuisine: 'Chinese' });
    const some = await user.call('search_restaurants', { cuisine: 'Chinese', without: ['Soya', 'peanuts'] });
    expect(all.total_matching_dishes).toBeGreaterThan(some.total_matching_dishes);
    for (const d of dishes(some)) expect(d.allergens.filter((a: string) => ['soy', 'peanut'].includes(a))).toEqual([]);
    for (const d of dishes(await user.call('search_restaurants', { query: 'non veg biryani' }))) expect(d.veg_type).toBe('nonveg');
    const said = await user.call('search_restaurants', { query: 'chinese no soy or peanuts' });
    expect(said.total_matching_dishes).toBe(some.total_matching_dishes);
    expect((await user.call('search_restaurants', { without: ['mushroom'] })).only_checked_in_dish_names).toEqual(['mushroom']);
    expect((await user.call('search_restaurants', { cuisine: 'Chinese' })).total_matching_dishes).toBe(all.total_matching_dishes);
  });

  it('reads a whole sentence in the query field', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const dishes = async (query: string) => (await s.call('search_restaurants', { query, limit: 20 })).restaurants.flatMap((r: any) => r.dishes);
    for (const sentence of [
      'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
      'spicy veg food under 300 in 30 minutes', 'mujhe kuch teekha veg khilao 300 ke andar, 30 min, no peanut',
    ]) {
      const list = await dishes(sentence);
      expect(list.length, sentence).toBeGreaterThan(0);
      for (const d of list) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.veg_type).toBe('veg');
      }
    }
    const names = async (query: string) => [...new Set((await dishes(query)).map((d: any) => d.name))].sort();
    const plain = await names('mysore masala dosa');
    expect(plain.length).toBeGreaterThan(0);
    for (const same of ['mysore masala dosa for 2', '2 mysore masala dosa', 'I want two plates of mysore masala dosa please']) expect(await names(same)).toEqual(plain);
    // The number in a restaurant's name still counts.
    const [r] = (await s.call('search_restaurants', { limit: 1 })).restaurants;
    expect((await s.call('search_restaurants', { query: r.name })).restaurants.map((x: any) => x.name)).toEqual([r.name]);
  });

  it('keeps the number of portions when a dish is swapped', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const [r] = (await s.call('search_restaurants', { limit: 1 })).restaurants;
    const [a, b] = (await s.call('get_menu', { restaurant_id: r.restaurant_id })).dishes;
    await s.call('add_to_cart', { dish_id: a.dish_id, quantity: 2 });
    const swapped = await s.call('add_to_cart', { dish_id: b.dish_id, replaces_dish_id: a.dish_id });
    expect(swapped.items.map((i: any) => [i.dish_id, i.quantity])).toEqual([[b.dish_id, 2]]);
    const one = await s.call('add_to_cart', { dish_id: a.dish_id, replaces_dish_id: b.dish_id, quantity: 1 });
    expect(one.items.map((i: any) => [i.dish_id, i.quantity])).toEqual([[a.dish_id, 1]]);
  });

  it('answers strange input with a clear refusal, never a crash', async () => {
    const odd = await requestToken({ diet: 'veg', allergens: ['constructor', '__proto__'], city: 'constructor', budget: 'toString' });
    expect(odd.status).toBeLessThan(500);
    const s = await connect({ diet: 'veg', allergens: [], city: 'Delhi' });
    for (const [tool, args] of [
      ['search_restaurants', { city: 'constructor' }], ['search_restaurants', { query: 'constructor \0 __proto__' }], ['get_menu', { restaurant_id: 'R0\0' }],
      ['add_to_cart', { dish_id: '\0' }], ['place_order', { confirmation_id: '\0' }], ['track_order', { order_id: 'x\0' }],
    ] as const) {
      expect((await s.call(tool, args)).error?.code, tool).not.toBe('INTERNAL');
    }
    // A model that fills every optional field with null means "not given".
    const nulls = await s.call('search_restaurants', { query: 'paneer', cuisine: null, max_price: null, limit: null });
    expect(nulls.total_matching_dishes).toBeGreaterThan(0);
    // Errors carry text only, because some clients check structuredContent against the output schema.
    const refused: any = await s.client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R999' } });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toBeUndefined();
  });

  it('forgives spelling and names the filter that is in the way', async () => {
    const s = await connect({ diet: 'nonveg', allergens: [], city: 'Mumbai' });
    const typo = await s.call('search_restaurants', { query: 'chiken biriyani' });
    expect(typo.spelling_corrected).toEqual({ chiken: 'chicken', biriyani: 'biryani' });
    expect(typo.total_matching_dishes).toBeGreaterThan(0);
    const cheap = await s.call('search_restaurants', { query: 'chicken biryani', max_price: 20 });
    expect(cheap.relax_one_filter[0].drop).toBe('max_price');
  });
});
