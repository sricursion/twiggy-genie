import { db } from './db';
import { ToolError } from './errors';
import { distanceKm, etaMinutes, travelMinutes } from './geo';
import { checkDish, type Block, type Dish, type Profile } from './policy';
import { parseAllergens, resolveCity, servedCities } from './profile';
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
  without?: string[];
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

export function dishView(entry: Pick<Entry, 'dish' | 'eta'> & { breaks?: string[] }, user: Profile) {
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
    ...(entry.breaks ? { breaks_limits: entry.breaks } : {}),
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
  // Dishes above the user's own budget come last, however good they are.
  const over = (e: Entry) => Number(user.budget !== null && e.dish.price > user.budget);
  for (const entry of [...entries].sort((a, b) => over(a) - over(b) || compare[sort](a, b))) {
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

/** Every dish in the city, with its delivery time and what stops this user from eating it. */
async function dishesOf(restaurants: Restaurant[], user: Profile): Promise<Entry[]> {
  const places = new Map(restaurants.map((restaurant) => {
    const km = distanceKm(restaurant, user);
    return [restaurant.id, { restaurant, km, travel: travelMinutes(km) }];
  }));
  const dishes = await (await db()).query<Dish>(
    `select ${DISH_COLUMNS} from dishes where restaurant_id = any($1)`, [[...places.keys()]]);
  return dishes.map((dish) => {
    const place = places.get(dish.restaurant_id)!;
    return {
      dish, ...place,
      eta: etaMinutes(dish.prep_minutes, place.travel),
      blocks: checkDish(dish, user),
      dishWords: new Set(words(dish.name)),
      foodWords: new Set(words(`${dish.name} ${place.restaurant.cuisine}`)),
    };
  });
}

interface Understood {
  /** A word was typed that should name something, whether or not Twiggy knows it. */
  named: boolean;
  /** The words to look for, with spelling put right. */
  terms: string[];
  corrected: Record<string, string>;
  unknown: string[];
  /** At least one word is from a restaurant's name and from no dish or cuisine. */
  place: boolean;
  /** Words such as "spicy", read as filters. */
  wishes: Omit<Reading, 'names'>;
}

/** Sorts typed words into names to look for, wishes, spelling mistakes and words no menu has. */
async function understand(typed: string, open: Entry[]): Promise<Understood> {
  const result: Understood = { named: false, terms: [], corrected: {}, unknown: [], place: false, wishes: {} };
  let asked = [...new Set(words(typed))];
  if (!asked.length) return result;
  // Words are checked against everything Twiggy sells anywhere, so that a dish
  // that exists in another city is not mistaken for a typo.
  const names = await (await db()).query(
    `select name, true as food from dishes union select cuisine, true from restaurants union select name, false from restaurants`);
  const vocabulary = new Set(names.flatMap((row) => words(row.name)));
  const foods = new Set(names.flatMap((row) => (row.food ? words(row.name) : [])));
  // "Street food" and "veg biryani" are names as they stand. Otherwise words
  // such as "food", "jain" or "spicy" describe the dish and become filters.
  const literal = asked.every((w) => vocabulary.has(w)) && matchText(open, asked).length;
  if (!literal) {
    const { names: rest, ...wishes } = readQuery(typed);
    asked = [...new Set(rest)];
    result.wishes = wishes;
  }
  const terms = new Set<string>();
  for (const word of asked) {
    const known = vocabulary.has(word);
    if (!known && /^\d+$/.test(word)) continue;
    result.named = true;
    const guess = known ? word : closestWord(word, vocabulary);
    if (!guess) result.unknown.push(word);
    else {
      terms.add(guess);
      if (!known) result.corrected[word] = guess;
    }
  }
  result.terms = [...terms];
  result.place = result.terms.some((t) => !foods.has(t) && !/^\d+$/.test(t));
  return result;
}

interface Test {
  name: string;
  ok: (e: Entry) => boolean;
  /** About what is in the food. Never dropped, not even to have something to offer. */
  food: boolean;
  /** The filter this is about, also when it was said in the query. */
  limit: string;
}

/** One test for each limit. A filter wins over a word in the query that says the same thing. */
function testsFor(filters: SearchFilters, wishes: Understood['wishes'], cuisine?: string): Test[] {
  const tests: Test[] = [];
  const add = (name: string, value: unknown, ok: Test['ok'], food = false, limit = name) => {
    if (value !== undefined && value !== false) tests.push({ name, ok, food, limit });
  };
  const limits = (name: (filter: string) => string, f: SearchFilters) => {
    add(name('min_spice'), f.min_spice, (e) => e.dish.spice_level >= f.min_spice!, false, 'min_spice');
    add(name('max_spice'), f.max_spice, (e) => e.dish.spice_level <= f.max_spice!, false, 'max_spice');
    add(name('max_price'), f.max_price, (e) => e.dish.price <= f.max_price!, false, 'max_price');
    add(name('min_rating'), f.min_rating, (e) => e.restaurant.rating >= f.min_rating!, false, 'min_rating');
    add(name('max_eta_minutes'), f.max_eta_minutes, (e) => e.eta !== null && e.eta <= f.max_eta_minutes!, false, 'max_eta_minutes');
  };
  add('cuisine', cuisine, (e) => e.restaurant.cuisine === cuisine);
  add('veg_only', filters.veg_only, (e) => e.dish.veg_type === 'veg', true);
  if (filters.without?.length) {
    // The same check as for a saved allergy, for this search only.
    const avoid = { diet: 'nonveg' as const, ...parseAllergens(filters.without) };
    add('without', true, (e) => !checkDish(e.dish, avoid).length, true);
  }
  limits((filter) => filter, filters);
  add('query', wishes.veg_only, (e) => e.dish.veg_type === 'veg', true);
  add('query', wishes.nonveg_only, (e) => e.dish.veg_type === 'nonveg');
  add('query', wishes.jain_only, (e) => e.dish.jain_friendly, true);
  const said = Object.fromEntries(Object.entries(wishes).filter(([name]) => filters[name as keyof SearchFilters] === undefined));
  limits(() => 'query', said);
  add('query', wishes.without, (e) => !e.dish.allergens.some((a) => wishes.without!.includes(a)), true);
  return tests;
}

/** The dishes closest to what was asked that this user can have right now. */
function closest(passing: Entry[], blocked: Entry[], terms: string[]): Entry[] {
  const score = (e: Entry) => terms.filter((t) => e.foodWords.has(t)).length;
  const best = Math.max(0, ...passing.map(score));
  if (best > 0) return passing.filter((e) => score(e) === best);
  const cuisines = new Set(blocked.map((e) => e.restaurant.cuisine));
  const alike = passing.filter((e) => cuisines.has(e.restaurant.cuisine));
  return alike.length ? alike : passing;
}

export async function searchRestaurants(user: Profile, filters: SearchFilters) {
  const city = filters.city ? await resolveCity(filters.city) : { name: user.city };
  const restaurants = await (await db()).query<Restaurant>(
    `select ${RESTAURANT_COLUMNS} from restaurants where city = $1`, [city.name]);
  if (!restaurants.length) {
    const cities = (await servedCities()).map((c) => c.name);
    return {
      city: city.name, restaurants: [], total_matching_dishes: 0,
      message: `Twiggy does not deliver in ${city.name}. It serves ${cities.join(', ')}.`,
    };
  }
  const open = await dishesOf(restaurants.filter((r) => r.is_open), user);
  const cuisine = restaurants.map((r) => r.cuisine).find((name) => words(name).join() === words(filters.cuisine ?? '').join());
  const { named, terms, corrected, unknown, place, wishes } = await understand(
    `${filters.query ?? ''} ${cuisine ? '' : filters.cuisine ?? ''}`, open);
  const tests = testsFor(filters, wishes, cuisine);

  // "Spicy dinner for my family": with a wish to go by, a word no menu has does not empty the search.
  const ignored = !terms.length && Object.keys(wishes).length ? unknown : [];
  const textMatches = named && !terms.length && !ignored.length ? [] : matchText(open, terms);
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
  if (Object.keys(wishes).length) result.query_read_as = wishes;
  if (unknown.length) result.words_not_on_any_menu = unknown;
  const untracked = parseAllergens(filters.without).other_allergens;
  if (untracked.length) result.only_checked_in_dish_names = untracked;
  if (blocked.length) {
    result.hidden_for_your_safety = {
      ...tally(blocked),
      examples: blocked.slice(0, 3).map((e) => `${e.dish.name} ${e.blocks.map((b) => b.reason).join('; it ')}`),
    };
  }
  if (closed.length) result.closed_now = closed.map((r) => ({ restaurant_id: r.id, name: r.name }));
  if (city.name !== user.city) result.cannot_deliver = `These restaurants are in ${city.name}. They cannot deliver to the user's address in ${user.city}.`;
  if (allowed.length) {
    if (ignored.length) {
      result.message = `No menu has "${ignored.join(' ')}", so these dishes only match the rest of the request. If that is a food, tell the user Twiggy does not have it and do not order another dish in its place.`;
    }
    return result;
  }

  // Nothing fits. Say which single limit is in the way, and offer something real.
  const pool = textMatches.filter((e) => !e.blocks.length);
  if (pool.length) {
    result.relax_one_filter = tests.map((t) => {
      const others = pool.filter((e) => tests.every((o) => o === t || o.ok(e)));
      return others.length ? { drop: t.name, matches: others.length, best: dishView(others.sort(compare[sort])[0], user) } : null;
    }).filter(Boolean);
  }
  // Another dish within every limit, if need be from another cuisine.
  const without = (dropped: (t: Test) => boolean) => open.filter((e) => !e.blocks.length && tests.every((t) => dropped(t) || t.ok(e)));
  const exact = without(() => false);
  const within = exact.length ? exact : without((t) => t.name === 'cuisine');
  result.alternatives = group(closest(within, blocked, terms), user, sort, 3);
  // Failing that, the nearest dishes outside the limits. They are kept apart, so nobody orders one unawares.
  const beyond = within.length ? [] : without((t) => !t.food)
    .map((e) => ({ ...e, breaks: [...new Set(tests.filter((t) => !t.ok(e)).map((t) => t.limit))] }));
  if (beyond.length) {
    const byPrice = (filters.max_price ?? wishes.max_price) !== undefined;
    result.outside_limits = group(closest(beyond, blocked, terms), user, byPrice ? 'price' : sort, 3);
  }
  const see = beyond.length ? 'outside_limits' : 'alternatives';
  const what = [filters.query, filters.cuisine].filter(Boolean).join(' ') || 'those filters';
  result.message = blocked.length
    ? `Every match for "${what}" in ${city.name} is blocked by your diet or allergies. Nothing was relaxed. See ${see}.`
    : textMatches.length
      ? `Nothing for "${what}" in ${city.name} passes every filter. See relax_one_filter and ${see}.`
      : `Nothing in ${city.name} matches "${what}".${place && !closed.length ? ' No restaurant with that name exists there, not even a closed one. Tell the user exactly that.' : ''} See ${see}, and tell the user it is not the same thing.`;
  if (beyond.length) result.message += ' No other dish is within the limits either. Each dish in outside_limits breaks the ones named in its breaks_limits. Tell the user which before you add one.';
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
    can_order: restaurant.is_open && restaurant.city === user.city,
    dish_count: dishes.length,
    dishes: checked.filter((c) => !c.blocks.length).map((c) => dishView(c, user)),
    blocked_dishes: checked.filter((c) => c.blocks.length).map((c) => ({
      dish_id: c.dish.id, name: c.dish.name, reason: `${c.dish.name} ${c.blocks.map((b) => b.reason).join('; it ')}`,
    })),
    ...(!restaurant.is_open ? { message: `${restaurant.name} is closed and cannot take orders right now.` }
      : restaurant.city !== user.city ? { message: `${restaurant.name} is in ${restaurant.city} and cannot deliver to ${user.city}.` } : {}),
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
