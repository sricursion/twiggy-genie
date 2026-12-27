import { beforeAll, describe, expect, it } from 'vitest';
import { POST as guest } from '../app/api/auth/guest/route';
import { POST as login } from '../app/api/auth/login/route';
import { POST as signup } from '../app/api/auth/signup/route';
import { GET as readCart, POST as changeCart } from '../app/api/cart/route';
import { DELETE as clearChat, GET as readChat } from '../app/api/chat/route';
import { GET as viewGroup, POST as joinGroup } from '../app/api/group/[code]/route';
import { POST as startGroup } from '../app/api/group/route';
import { POST as place } from '../app/api/orders/route';
import { POST as preview } from '../app/api/orders/preview/route';
import { GET as readProfile, PATCH as editProfile } from '../app/api/profile/route';
import { GET as search } from '../app/api/restaurants/route';
import { GET as ideas } from '../app/api/suggestions/route';
import { DELETE as disconnect, POST as newToken } from '../app/api/tokens/route';
import { tightenProfile } from '../lib/auth';
import { dropBlocked } from '../lib/cart';
import { openChoices } from '../lib/catalog';
import { seedDemoUsers } from '../lib/demo';
import { leaveOut, offerTools, saidToLeaveOut } from '../lib/gates';
import { previewSeen } from '../lib/genie';
import { forWeather } from '../lib/suggest';
import { connectWith, isLive, requestToken, sql, startDatabase } from './helpers';

const ORIGIN = 'http://twiggy.test';
type Handler = (request: Request, context: { params: Promise<any> }) => Promise<Response>;

async function call(handler: Handler, options: { body?: unknown; cookie?: string; origin?: string; params?: object; method?: string; query?: string } = {}) {
  const headers = new Headers({ host: 'twiggy.test', origin: options.origin ?? ORIGIN });
  if (options.cookie) headers.set('cookie', options.cookie);
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
  const response = await handler(
    new Request(`${ORIGIN}/api?${options.query ?? ''}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) }),
    { params: Promise.resolve(options.params ?? {}) });
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], setCookie: response.headers.get('set-cookie'), data: await response.json() };
}

let people = 0;
async function member(profile: object = {}) {
  const email = `person${++people}@example.com`;
  const made = await call(signup, { body: { name: 'Asha', email, password: 'long enough', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1500, ...profile } });
  return { email, cookie: made.cookie!, made };
}
const dish = async (where: string) => (await sql(
  `select d.id, d.restaurant_id, d.price from dishes d join restaurants r on r.id = d.restaurant_id
   where r.is_open and r.city = 'Bengaluru' and ${where} order by d.id limit 1`))[0];

describe.skipIf(isLive)('web API', () => {
  beforeAll(startDatabase);

  it('signs up, logs in, and never returns or stores a plain password', async () => {
    const { email, made } = await member();
    expect(made.status).toBe(201);
    expect(made.setCookie).toMatch(/HttpOnly; SameSite=Lax/);
    expect(JSON.stringify(made.data)).not.toMatch(/password|long enough/);
    const [row] = await sql('select password_hash from users where email = $1', [email]);
    expect(row.password_hash).not.toContain('long enough');
    expect((await call(login, { body: { email: email.toUpperCase(), password: 'long enough' } })).status).toBe(200);
    expect((await call(login, { body: { email, password: 'wrong one' } })).status).toBe(401);
    expect((await call(login, { body: { email: 'nobody@example.com', password: 'wrong one' } })).status).toBe(401);
  });

  it('needs a session, and refuses changes sent from another website', async () => {
    expect((await call(readCart)).status).toBe(401);
    const { cookie } = await member();
    const stolen = await call(changeCart, { cookie, origin: 'https://evil.example', body: { dish_id: 'D0001' } });
    expect(stolen.data.error.code).toBe('WRONG_ORIGIN');
  });

  it('applies the same rules as MCP: blocked dish, preview, then one order', async () => {
    const { cookie } = await member();
    const peanut = await dish(`'peanut' = any(d.allergens) and d.veg_type = 'veg'`);
    expect((await call(changeCart, { cookie, body: { dish_id: peanut.id } })).data.error.code).toBe('ALLERGEN_BLOCKED');
    const fine = await dish(`not 'peanut' = any(d.allergens) and d.veg_type = 'veg'`);
    await call(changeCart, { cookie, body: { dish_id: fine.id } });
    expect((await call(place, { cookie, body: { confirmation_id: 'cnf_made_up' } })).data.error.code).toBe('CONFIRMATION_NOT_FOUND');
    const { data: quote } = await call(preview, { cookie, body: {} });
    const other = await member();
    expect((await call(place, { cookie: other.cookie, body: { confirmation_id: quote.confirmation_id } })).data.error.code).toBe('CONFIRMATION_NOT_FOUND');
    expect((await call(place, { cookie, body: { confirmation_id: quote.confirmation_id } })).data.status).toBe('PLACED');
  });

  it('kills an open preview and clears the cart of what a new allergy rules out', async () => {
    const { cookie } = await member({ allergens: [] });
    const peanut = await dish(`'peanut' = any(d.allergens) and d.veg_type = 'veg'`);
    await call(changeCart, { cookie, body: { dish_id: peanut.id } });
    const { data: quote } = await call(preview, { cookie, body: {} });
    const { data: saved } = await call(editProfile, { cookie, method: 'PATCH', body: { allergens: ['peanut'] } });
    expect(saved.removed_from_cart).toEqual([quote.items[0].name]);
    expect((await call(place, { cookie, body: { confirmation_id: quote.confirmation_id } })).data.error).toBeDefined();
    expect((await call(preview, { cookie, body: {} })).data.error.code).toBe('CART_EMPTY');
  });

  it('lets friends add to a shared cart, under the host\'s rules and without seeing private data', async () => {
    const { cookie } = await member();
    const fine = await dish(`not 'peanut' = any(d.allergens) and d.veg_type = 'veg'`);
    await call(changeCart, { cookie, body: { dish_id: fine.id } });
    const { data: { url } } = await call(startGroup, { cookie, body: {} });
    const params = { code: url.split('/').at(-1) };
    const seen = await call(viewGroup, { params });
    expect(JSON.stringify(seen.data)).not.toMatch(/budget|address|City centre|email|allergy/);
    expect(seen.data.dishes.every((d: any) => !d.allergens.includes('peanut') && d.veg_type === 'veg')).toBe(true);
    const joined = await call(joinGroup, { params, body: { name: 'Priya', dish_id: seen.data.dishes.at(-1).dish_id } });
    expect(joined.data.split.map((p: any) => p.name)).toEqual(['Asha', 'Priya']);
    const [bad] = await sql(`select id from dishes where restaurant_id = $1 and ('peanut' = any(allergens) or veg_type <> 'veg') limit 1`, [fine.restaurant_id]);
    if (bad) expect((await call(joinGroup, { params, body: { name: 'Priya', dish_id: bad.id } })).status).toBeGreaterThanOrEqual(400);
    expect((await call(viewGroup, { params: { code: 'NOPE' } })).status).toBe(404);
  });

  it('splits the bill when two friends want the same dish, and lets them follow the order', async () => {
    const { cookie } = await member();
    const { id, price } = await dish(`not 'peanut' = any(d.allergens) and d.veg_type = 'veg'`);
    await call(changeCart, { cookie, body: { dish_id: id } });
    const { data: { url } } = await call(startGroup, { cookie, body: {} });
    expect((await call(startGroup, { cookie, body: {} })).data.url).toBe(url);
    const params = { code: url.split('/').at(-1) };
    for (const name of ['Priya', 'Rahul', 'priya']) await call(joinGroup, { params, body: { name, dish_id: id } });
    const split = async () => (await call(viewGroup, { params })).data.split.map((p: any) => [p.name, p.total]);
    expect(await split()).toEqual([['Asha', price], ['Priya', 2 * price], ['Rahul', price]]);
    // The host's own portion goes first when the host lowers the number.
    await call(changeCart, { cookie, body: { dish_id: id, mode: 'set', quantity: 3 } });
    expect(await split()).toEqual([['Priya', 2 * price], ['Rahul', price]]);

    const { data: quote } = await call(preview, { cookie, body: {} });
    const first = await call(place, { cookie, body: { confirmation_id: quote.confirmation_id } });
    if (first.data.error) await call(place, { cookie, body: { confirmation_id: quote.confirmation_id, acknowledgement_code: first.data.error.acknowledgement_code } });
    const after = await call(viewGroup, { params });
    expect(after.data.order.status).toBe('PLACED');
    expect(after.data.split.map((p: any) => p.name)).toEqual(['Priya', 'Rahul']);
    expect(JSON.stringify(after.data)).not.toMatch(/City centre|address|order_id/);
    // The link is spent: the host's next cart is private again.
    expect((await call(joinGroup, { params, body: { name: 'Priya', dish_id: id } })).data.error.code).toBe('ALREADY_ORDERED');
    await call(changeCart, { cookie, body: { dish_id: id } });
    expect((await call(viewGroup, { params })).data.order.status).toBe('PLACED');
    expect((await call(startGroup, { cookie, body: {} })).data.url).not.toBe(url);
  });

  it('does not tell a friend why a dish is refused', async () => {
    const { cookie } = await member();
    const [bad] = await sql(
      `select bad.id, good.id as good from dishes bad join dishes good on good.restaurant_id = bad.restaurant_id join restaurants r on r.id = bad.restaurant_id
       where r.city = 'Bengaluru' and r.is_open and 'peanut' = any(bad.allergens) and good.veg_type = 'veg' and not 'peanut' = any(good.allergens) limit 1`);
    await call(changeCart, { cookie, body: { dish_id: bad.good } });
    const { data: { url } } = await call(startGroup, { cookie, body: {} });
    const refused = await call(joinGroup, { params: { code: url.split('/').at(-1) }, body: { name: 'Priya', dish_id: bad.id } });
    expect(refused.data.error.code).toBe('NOT_AVAILABLE');
    expect(JSON.stringify(refused.data)).not.toMatch(/peanut|allerg|diet|veg/i);
  });

  it('gives a guest no email, password or address of their choosing', async () => {
    const made = await call(guest, { body: { diet: 'jain', email: 'victim@example.com', password: 'x', name: 'Admin', address: 'Elsewhere' } });
    expect(made.status).toBe(201);
    expect(made.data.user).toMatchObject({ kind: 'guest', name: 'Guest', diet: 'jain', address: 'City centre, Bengaluru' });
    expect(await sql(`select 1 from users where email = 'victim@example.com'`)).toEqual([]);
  });

  it('lets an assistant order but not edit the profile or make tokens, and can cut it off', async () => {
    const { cookie } = await member();
    const { token } = (await call(newToken, { cookie, body: {} })).data;
    const assistant = `twiggy_session=${token}`;
    expect((await call(editProfile, { cookie: assistant, method: 'PATCH', body: { allergens: [] } })).data.error.code).toBe('NOT_FOR_ASSISTANTS');
    expect((await call(newToken, { cookie: assistant, body: {} })).status).toBe(403);
    expect((await call(readChat, { cookie: assistant })).status).toBe(403);
    expect((await call(clearChat, { cookie: assistant, method: 'DELETE' })).status).toBe(403);
    expect((await call(readProfile, { cookie })).data.user.allergens).toEqual(['peanut']);
    expect((await (await connectWith(token)).call('view_cart')).total).toBe(0);
    expect((await call(disconnect, { cookie, method: 'DELETE' })).data).toEqual({ revoked: 1 });
    await expect(connectWith(token)).rejects.toThrow();
    expect((await call(readCart, { cookie })).status).toBe(200);
  });

  it('lets a test user chat, and nothing more than any other assistant', async () => {
    const { token } = await (await requestToken({ diet: 'veg', allergens: ['peanut'] })).json();
    const cookie = `twiggy_session=${token}`;
    expect((await call(readChat, { cookie })).status).toBe(200);
    expect((await call(editProfile, { cookie, method: 'PATCH', body: { allergens: [] } })).status).toBe(403);
    expect((await call(newToken, { cookie, body: {} })).status).toBe(403);
    expect((await call(disconnect, { cookie, method: 'DELETE' })).status).toBe(403);
    expect((await call(readProfile, { cookie })).data.user.allergens).toEqual(['peanut']);
  });

  it('never loosens a profile because a field is null or empty', async () => {
    const { cookie } = await member();
    const { data } = await call(editProfile, { cookie, method: 'PATCH', body: { diet: null, allergens: null, city: '', budget: null } });
    expect(data.user).toMatchObject({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: null });
    expect((await call(editProfile, { cookie, method: 'PATCH', body: { allergens: [] } })).data.user.allergens).toEqual([]);
  });

  it('refuses a misspelt filter, ignores an empty one, and keeps to max_total', async () => {
    const { cookie } = await member();
    const wrong = await call(search, { cookie, query: 'max_eta=20' });
    expect(wrong.status).toBe(400);
    expect(wrong.data.error.next).toContain('max_eta_minutes');
    expect((await call(search, { cookie, query: 'max_price=-1' })).status).toBe(400);
    const all = (await call(search, { cookie })).data.total_matching_dishes;
    expect((await call(search, { cookie, query: 'max_price=&cuisine=' })).data.total_matching_dishes).toBe(all);
    expect((await call(search, { cookie, query: 'max_price=150' })).data.total_matching_dishes).toBeLessThan(all);
    await call(changeCart, { cookie, body: { dish_id: (await dish(`d.veg_type = 'veg' and not 'peanut' = any(d.allergens)`)).id } });
    expect((await call(preview, { cookie, body: { max_total: 1 } })).data.error.code).toBe('OVER_MAX_TOTAL');
    expect((await call(preview, { cookie, body: { max_total: 'x' } })).status).toBe(400);
  });

  it('takes a dish out of the cart when a new allergy blocks it', async () => {
    const { cookie, made: { data: { user } } } = await member({ diet: 'nonveg', allergens: [] });
    const paneer = await dish(`'dairy' = any(d.allergens) and exists (select 1 from dishes o where o.restaurant_id = r.id and not 'dairy' = any(o.allergens))`);
    const [fine] = await sql(`select id from dishes where restaurant_id = $1 and not 'dairy' = any(allergens) limit 1`, [paneer.restaurant_id]);
    for (const id of [paneer.id, fine.id]) await call(changeCart, { cookie, body: { dish_id: id } });
    expect(await dropBlocked(user)).toEqual([]);
    await tightenProfile(user.id, { allergies: ['milk'] });
    expect(await dropBlocked(user)).toHaveLength(1);
    expect((await call(readCart, { cookie })).data.items.map((i: any) => i.dish_id)).toEqual([fine.id]);
  });

  it('saves an allergy said in the chat, and cannot be talked out of one', async () => {
    const { cookie, made } = await member({ diet: 'nonveg', allergens: ['peanut'] });
    const { id } = made.data.user;
    const soy = await dish(`'soy' = any(d.allergens) and not 'peanut' = any(d.allergens)`);
    await call(changeCart, { cookie, body: { dish_id: soy.id } });
    const { confirmation_id } = (await call(preview, { cookie, body: {} })).data;
    expect(await tightenProfile(id, { allergies: ['peanuts'], diet: 'nonveg' })).toMatchObject({ profile_version: 1 });
    expect(await tightenProfile(id, { allergies: ['Soya'], diet: 'eggetarian' })).toMatchObject({ allergens: ['peanut', 'soy'], diet: 'eggetarian' });
    expect(await tightenProfile(id, { allergies: [], diet: 'nonveg' })).toMatchObject({ allergens: ['peanut', 'soy'], diet: 'eggetarian' });
    expect((await call(place, { cookie, body: { confirmation_id } })).data.error).toBeDefined();
    expect((await call(changeCart, { cookie, body: { dish_id: soy.id } })).data.error.code).toBe('ALLERGEN_BLOCKED');
  });

  it('gives Genie place_order only for a preview from before the message, once', async () => {
    const { cookie, made } = await member();
    const sent: any[] = [];
    const tools: any = { view_cart: {}, place_order: { execute: async (input: any) => { sent.push(input); return 'placed'; } } };
    expect(offerTools(tools, await previewSeen(made.data.user))).not.toHaveProperty('place_order');

    await call(changeCart, { cookie, body: { dish_id: (await dish(`d.veg_type = 'veg' and not 'peanut' = any(d.allergens)`)).id } });
    const { confirmation_id } = (await call(preview, { cookie, body: {} })).data;
    const seen = await previewSeen(made.data.user);
    expect(seen!.id).toBe(confirmation_id);
    const { place_order }: any = offerTools(tools, seen);
    expect(JSON.stringify(await place_order.execute({ confirmation_id: 'made-up' }))).toContain('PREVIEW_NOT_SEEN');
    expect(await place_order.execute({ confirmation_id })).toBe('placed');
    expect(JSON.stringify(await place_order.execute({ confirmation_id }))).toContain('ONE_TRY_PER_MESSAGE');
    expect(sent).toEqual([{ confirmation_id }]);
  });

  it('keeps "no peanuts" out of searches and the cart, also when the model forgets it', async () => {
    const say = (text: string): any => ({ id: text, role: 'user', parts: [{ type: 'text', text }] });
    const ordered: any = { id: 'o', role: 'assistant', parts: [{ type: 'dynamic-tool', toolName: 'place_order', toolCallId: 'c', state: 'output-available', input: {}, output: {} }] };
    const avoid = saidToLeaveOut([say("something spicy under 300, no peanuts, I'm vegetarian"), say('another one please')]);
    expect(avoid).toEqual(['peanut']);
    expect(saidToLeaveOut([say('no peanuts'), ordered, say('something sweet')])).toEqual([]);
    expect(saidToLeaveOut([say('no peanuts, no soy'), say('actually peanuts are fine')])).toEqual(['soy']);
    expect(saidToLeaveOut([say('no peanuts'), say('does it have peanuts?'), say('peanuts are not ok'), say('ok, the first one')])).toEqual(['peanut']);
    const calls: any[] = [];
    const log = (name: string) => ({ execute: async (input: any) => { calls.push([name, input]); return 'done'; } });
    const { search_restaurants, add_to_cart }: any = leaveOut({ search_restaurants: log('search'), add_to_cart: log('add') } as any, avoid);
    await search_restaurants.execute({ query: 'spicy' });
    expect(JSON.stringify(await add_to_cart.execute({ dish_id: (await dish(`'peanut' = any(d.allergens)`)).id }))).toContain('LEFT_OUT_THIS_TIME');
    const fine = { dish_id: (await dish(`not 'peanut' = any(d.allergens)`)).id };
    await add_to_cart.execute(fine);
    expect(calls).toEqual([['search', { query: 'spicy', without: ['peanut'] }], ['add', fine]]);
  });

  it('puts a demo account back to its printed profile at each login', async () => {
    await seedDemoUsers();
    const asha = { email: 'asha@demo.twiggy', password: 'twiggy-demo-asha' };
    const first = await call(login, { body: asha });
    await call(editProfile, { cookie: first.cookie, method: 'PATCH', body: { allergens: [], diet: 'nonveg', city: 'Pune' } });
    const { data } = await call(login, { body: asha });
    expect(data.user).toMatchObject({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', address: 'City centre, Bengaluru', budget: 500 });
    const again = await call(login, { body: asha });
    expect(again.data.user.profile_version).toBe(data.user.profile_version);
  });

  it('tells Genie the difference between closed and open with nothing suitable', async () => {
    const choices = await openChoices({ city: 'Chennai', diet: 'veg', allergens: ['soy'], other_allergens: [], budget: null } as any);
    // The one Chinese restaurant in Chennai is open, but every dish there has soy or meat.
    expect(choices.find((c) => c.cuisine === 'Chinese')).toEqual({ cuisine: 'Chinese', dishes: [] });
    expect(choices.find((c) => c.cuisine === 'Biryani')!.dishes.length).toBeGreaterThan(0);
  });

  it('suggests only dishes this user can eat and afford, whatever the weather', async () => {
    const { cookie } = await member({ diet: 'jain', budget: 400 });
    const { data } = await call(ideas, { cookie });
    expect(data.ideas.length).toBeGreaterThanOrEqual(3);
    for (const { text } of data.ideas.filter((i: any) => i.text.startsWith('Order '))) {
      const found = await sql(
        `select 1 from dishes d join restaurants r on r.id = d.restaurant_id where d.name like $1 || '%' and r.city = 'Bengaluru'
         and r.is_open and d.jain_friendly and not 'peanut' = any(d.allergens) and d.price <= 400 limit 1`, [text.slice(6)]);
      expect(found, text).toHaveLength(1);
    }
    expect(forWeather({ text: '', wet: true, degrees: 24 }).why).toMatch(/hot/);
    expect(forWeather({ text: '', wet: false, degrees: 34 }).why).toMatch(/light/);
    expect(forWeather({ text: '', wet: false, degrees: 12 }).why).toMatch(/warm/);
  });
});
