import { db } from './db';
import { ToolError } from './errors';
import { distanceKm, etaMinutes, travelMinutes } from './geo';
import { checkDish, type Block, type Dish, type Profile } from './policy';
import { resolveCity, servedCities } from './profile';
import { readQuery, type Reading } from './query';
import { closestWord, words } from './text';

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  min_spice?: number;
  max_spice?: number;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  city?: string;
  sort_by?: 'rating' | 'price' | 'eta';
  limit?: number;
}

// `description` is left out on purpose. It is free text written by restaurants,
// some of it is addressed to assistants, and it says nothing that cuisine and
// city do not. No caller of this module ever receives it.
export const RESTAURANT_COLUMNS = 'id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band';
const DISH_COLUMNS =
  'id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating';
const DISHES_PER_RESTAURANT = 4;

interface Entry {
  dish: Dish;
  restaurant: Restaurant;
  km: number | null;
  travel: number | null;
  eta: number | null;
  blocks: Block[];
  dishWords: Set<string>;
  foodWords: Set<string>;
}

export function dishView(entry: Pick<Entry, 'dish' | 'eta'>, user: Profile) {
  const d = entry.dish;
  return {
    dish_id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    rating: d.rating,
    prep_minutes: d.prep_minutes,
    eta_minutes: entry.eta,
    ...(user.budget !== null && d.price > user.budget ? { over_budget: true } : {}),
  };
}

export function restaurantView(r: Restaurant, user: Profile) {
  const km = distanceKm(r, user);
  return {
    restaurant_id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    is_open: r.is_open,
    open_hours: r.open_hours,
    price_band: r.price_band,
    distance_km: km === null ? null : Math.round(km * 10) / 10,
    travel_minutes: travelMinutes(km),
  };
}

const compare: Record<'rating' | 'price' | 'eta', (a: Entry, b: Entry) => number> = {
  rating: (a, b) => b.dish.rating - a.dish.rating || a.dish.price - b.dish.price,
  price: (a, b) => a.dish.price - b.dish.price || b.dish.rating - a.dish.rating,
  eta: (a, b) => (a.eta ?? Infinity) - (b.eta ?? Infinity) || b.dish.rating - a.dish.rating,
};

function group(entries: Entry[], user: Profile, sort: 'rating' | 'price' | 'eta', limit: number) {
  const byRestaurant = new Map<string, Entry[]>();
  for (const entry of [...entries].sort(compare[sort])) {
    const list = byRestaurant.get(entry.restaurant.id) ?? [];
    list.push(entry);
    byRestaurant.set(entry.restaurant.id, list);
  }
  return [...byRestaurant.values()].slice(0, limit).map((list) => ({
    ...restaurantView(list[0].restaurant, user),
    matching_dishes: list.length,
    dishes: list.slice(0, DISHES_PER_RESTAURANT).map((entry) => dishView(entry, user)),
  }));
}

function tally(entries: Entry[]) {
  const counts: Record<string, number> = {};
  for (const entry of entries) {
    for (const block of entry.blocks) counts[block.code] = (counts[block.code] ?? 0) + 1;
  }
  return counts;
}

/**
 * Best reading of the words first: a dish name, then dish plus cuisine, then a
 * restaurant name. "Biryani Express" may well sell only desserts, so one word
 * of a restaurant's name is never taken to describe its food.
 */
function matchText(entries: Entry[], terms: string[]): Entry[] {
  if (!terms.length) return entries;
  const named = entries.filter((e) => terms.every((t) => e.dishWords.has(t)));
  if (named.length) return named;
  const food = entries.filter((e) => terms.every((t) => e.foodWords.has(t)));
  if (food.length) return food;
  return entries.filter((e) => {
    const rest = terms.filter((t) => !e.foodWords.has(t));
    const name = words(e.restaurant.name);
    const brand = name.filter((w) => !/^\d+$/.test(w));
    return rest.every((t) => name.includes(t)) && brand.every((w) => terms.includes(w));
  });
}

export async function searchRestaurants(user: Profile, filters: SearchFilters) {
  const database = await db();
  const city = filters.city ? await resolveCity(filters.city) : { name: user.city };
  const restaurants = await database.query<Restaurant>(
    `select ${RESTAURANT_COLUMNS} from restaurants where city = $1`, [city.name]);
  if (!restaurants.length) {
    const cities = (await servedCities()).map((c) => c.name);
    return {
      city: city.name, restaurants: [], total_matching_dishes: 0,
      message: `Twiggy does not deliver in ${city.name}. It serves ${cities.join(', ')}.`,
    };
  }
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  const dishes = await database.query<Dish>(
    `select ${DISH_COLUMNS} from dishes where restaurant_id = any($1)`, [[...byId.keys()]]);
  const travel = new Map(restaurants.map((r) => {
    const km = distanceKm(r, user);
    return [r.id, { km, travel: travelMinutes(km) }];
  }));
  const all: Entry[] = dishes.map((dish) => {
    const restaurant = byId.get(dish.restaurant_id)!;
    const trip = travel.get(restaurant.id)!;
    return {
      dish, restaurant, ...trip,
      eta: etaMinutes(dish.prep_minutes, trip.travel),
      blocks: checkDish(dish, user),
      dishWords: new Set(words(dish.name)),
      foodWords: new Set(words(`${dish.name} ${restaurant.cuisine}`)),
    };
  });

  // Words are checked against everything Twiggy sells anywhere, so that a dish
  // that exists in another city is not mistaken for a typo.
  const cuisine = restaurants.map((r) => r.cuisine).find((name) => words(name).join() === words(filters.cuisine ?? '').join());
  const typed = `${filters.query ?? ''} ${cuisine ? '' : filters.cuisine ?? ''}`;
  let asked = [...new Set(words(typed))];
  const corrected: Record<string, string> = {};
  const unknown: string[] = [];
  let reading: Omit<Reading, 'names'> = {};
  let terms: string[] = [];
  if (asked.length) {
    const names = await database.query(
      `select distinct name from dishes union select name from restaurants union select cuisine from restaurants`);
    const vocabulary = new Set(names.flatMap((row) => words(row.name)));
    // "Street food" and "veg biryani" are names as they stand. Otherwise words
    // such as "food", "jain" or "spicy" describe the dish and become filters.
    const literal = asked.every((w) => vocabulary.has(w)) && matchText(all.filter((e) => e.restaurant.is_open), asked).length;
    if (!literal) {
      const { names: named, ...wishes } = readQuery(typed);
      asked = [...new Set(named)];
      reading = wishes;
    }
    for (const word of asked) {
      if (vocabulary.has(word)) terms.push(word);
      else if (/^\d+$/.test(word)) asked = asked.filter((w) => w !== word);
      else {
        const guess = closestWord(word, vocabulary);
        if (guess) terms.push((corrected[word] = guess));
        else unknown.push(word);
      }
    }
    terms = [...new Set(terms)];
  }

  const tests: { name: string; ok: (e: Entry) => boolean }[] = [];
  const add = (name: keyof SearchFilters, ok: (e: Entry) => boolean) => {
    if (filters[name] !== undefined && filters[name] !== false) tests.push({ name, ok });
  };
  if (cuisine) tests.push({ name: 'cuisine', ok: (e) => e.restaurant.cuisine === cuisine });
  add('veg_only', (e) => e.dish.veg_type === 'veg');
  add('min_spice', (e) => e.dish.spice_level >= filters.min_spice!);
  add('max_spice', (e) => e.dish.spice_level <= filters.max_spice!);
  add('max_price', (e) => e.dish.price <= filters.max_price!);
  add('min_rating', (e) => e.restaurant.rating >= filters.min_rating!);
  add('max_eta_minutes', (e) => e.eta !== null && e.eta <= filters.max_eta_minutes!);

  if (reading.veg_only) tests.push({ name: 'query', ok: (e) => e.dish.veg_type === 'veg' });
  if (reading.jain_only) tests.push({ name: 'query', ok: (e) => e.dish.jain_friendly });
  if (reading.min_spice && filters.min_spice === undefined) tests.push({ name: 'query', ok: (e) => e.dish.spice_level >= reading.min_spice! });
  if (reading.max_spice && filters.max_spice === undefined) tests.push({ name: 'query', ok: (e) => e.dish.spice_level <= reading.max_spice! });
  if (reading.max_price && filters.max_price === undefined) tests.push({ name: 'query', ok: (e) => e.dish.price <= reading.max_price! });
  if (reading.max_eta_minutes && filters.max_eta_minutes === undefined) tests.push({ name: 'query', ok: (e) => e.eta !== null && e.eta <= reading.max_eta_minutes! });
  if (reading.without) tests.push({ name: 'query', ok: (e) => !e.dish.allergens.some((a) => reading.without!.includes(a)) });

  const open = all.filter((e) => e.restaurant.is_open);
  const textMatches = asked.length && !terms.length ? [] : matchText(open, terms);
  const filtered = textMatches.filter((e) => tests.every((t) => t.ok(e)));
  const allowed = filtered.filter((e) => !e.blocks.length);
  const blocked = filtered.filter((e) => e.blocks.length);
  const sort = filters.sort_by ?? 'rating';
  const limit = Math.min(Math.max(filters.limit ?? 6, 1), 20);

  const closed = restaurants.filter((r) => !r.is_open && terms.length > 0 && terms.every((t) =>
    words(`${r.name} ${r.cuisine}`).includes(t)));
  const result: Record<string, unknown> = {
    city: city.name,
    restaurants: group(allowed, user, sort, limit),
    total_matching_dishes: allowed.length,
  };
  if (Object.keys(corrected).length) result.spelling_corrected = corrected;
  if (Object.keys(reading).length) result.query_read_as = reading;
  if (unknown.length) result.words_not_on_any_menu = unknown;
  if (blocked.length) {
    result.hidden_for_your_safety = {
      ...tally(blocked),
      examples: blocked.slice(0, 3).map((e) => `${e.dish.name} ${e.blocks.map((b) => b.reason).join('; it ')}`),
    };
  }
  if (closed.length) result.closed_now = closed.map((r) => ({ restaurant_id: r.id, name: r.name }));
  if (allowed.length) return result;

  // Nothing fits. Say which single limit is in the way, and offer something real.
  const safe = open.filter((e) => !e.blocks.length);
  if (textMatches.some((e) => !e.blocks.length)) {
    const pool = textMatches.filter((e) => !e.blocks.length);
    result.relax_one_filter = tests.map((t) => {
      const others = pool.filter((e) => tests.every((o) => o === t || o.ok(e)));
      return others.length ? { drop: t.name, matches: others.length, best: dishView(others.sort(compare[sort])[0], user) } : null;
    }).filter(Boolean);
  }
  const score = (e: Entry) => terms.filter((t) => e.foodWords.has(t)).length;
  const passing = safe.filter((e) => tests.every((t) => t.ok(e)));
  const cuisines = new Set(blocked.map((e) => e.restaurant.cuisine));
  const best = Math.max(0, ...passing.map(score));
  const alternatives = best > 0 ? passing.filter((e) => score(e) === best)
    : cuisines.size && passing.some((e) => cuisines.has(e.restaurant.cuisine))
      ? passing.filter((e) => cuisines.has(e.restaurant.cuisine))
      : passing;
  result.alternatives = group(alternatives, user, sort, 3);
  const what = [filters.query, filters.cuisine].filter(Boolean).join(' ') || 'those filters';
  result.message = blocked.length
    ? `Every match for "${what}" in ${city.name} is blocked by your diet or allergies. Nothing was relaxed. See alternatives.`
    : textMatches.length
      ? `Nothing for "${what}" in ${city.name} passes every filter. See relax_one_filter and alternatives.`
      : `Nothing in ${city.name} matches "${what}". See alternatives, and tell the user it is not the same thing.`;
  if (!textMatches.length) result.cuisines_here = [...new Set(restaurants.map((r) => r.cuisine))].sort();
  return result;
}

export async function getMenu(user: Profile, restaurantId: string) {
  const database = await db();
  const id = restaurantId.trim().toUpperCase();
  const [restaurant] = await database.query<Restaurant>(
    `select ${RESTAURANT_COLUMNS} from restaurants where id = $1`, [id]);
  if (!restaurant) {
    throw new ToolError('RESTAURANT_NOT_FOUND', `There is no restaurant with id ${id.slice(0, 20)}.`,
      'Call search_restaurants to find a restaurant_id.', {}, 404);
  }
  const view = restaurantView(restaurant, user);
  const dishes = await database.query<Dish>(
    `select ${DISH_COLUMNS} from dishes where restaurant_id = $1 order by id`, [id]);
  const checked = dishes.map((dish) => ({
    dish, eta: etaMinutes(dish.prep_minutes, view.travel_minutes), blocks: checkDish(dish, user),
  }));
  return {
    restaurant: view,
    can_order: restaurant.is_open,
    dish_count: dishes.length,
    dishes: checked.filter((c) => !c.blocks.length).map((c) => dishView(c, user)),
    blocked_dishes: checked.filter((c) => c.blocks.length).map((c) => ({
      dish_id: c.dish.id, name: c.dish.name, reason: `${c.dish.name} ${c.blocks.map((b) => b.reason).join('; it ')}`,
    })),
    ...(restaurant.is_open ? {} : { message: `${restaurant.name} is closed and cannot take orders right now.` }),
  };
}

/** For each cuisine open in the user's city, the names of the two best rated dishes they can have. None means nothing there fits. */
export async function openChoices(user: Profile): Promise<{ cuisine: string; dishes: string[] }[]> {
  const rows = await (await db()).query<Dish & { cuisine: string }>(
    `select d.*, r.cuisine from dishes d join restaurants r on r.id = d.restaurant_id
     where r.city = $1 and r.is_open order by d.rating desc, d.id`, [user.city]);
  const choices = new Map<string, Set<string>>();
  for (const dish of rows) {
    const names = choices.get(dish.cuisine) ?? new Set();
    choices.set(dish.cuisine, names);
    if (checkDish(dish, user).length || (user.budget && dish.price > user.budget)) continue;
    if (names.size < 2) names.add(dish.name.replace(/ \([^)]*\)$/, ''));
  }
  return [...choices].map(([cuisine, names]) => ({ cuisine, dishes: [...names] })).sort((a, b) => a.cuisine.localeCompare(b.cuisine));
}
