import { db, type Queryable } from './db';
import { ToolError } from './errors';
import { defaultAddress, parseAllergens, parseBudget, parseDiet, resolveCity } from './profile';
import type { Diet, Profile } from './policy';
import { hashPassword, randomId, sha256, verifyPassword } from './secrets';

const PROFILE_COLUMNS =
  'id, kind, name, email, diet, allergens, other_allergens, city, address, lat, lng, budget, profile_version';
const DAY = 86_400_000;
const LIFETIME_DAYS = { session: 60, mcp: 120 };

export interface ProfileInput {
  name?: unknown;
  diet?: unknown;
  allergens?: unknown;
  city?: unknown;
  address?: unknown;
  budget?: unknown;
}

const clean = (value: unknown, max: number) =>
  String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

async function normalise(input: ProfileInput) {
  const cityGiven = clean(input.city, 60);
  const city = await resolveCity(cityGiven || 'Bengaluru');
  const parsed = parseAllergens(input.allergens);
  const notes: string[] = [];
  if (/^\s*vegan\s*$/i.test(String(input.diet ?? ''))) {
    parsed.allergens = [...new Set([...parsed.allergens, 'dairy'])].sort();
    notes.push('Vegan is stored as vegetarian with dairy avoided.');
  }
  const diet = parseDiet(input.diet);
  if (!diet) notes.push('No diet given, so no diet limits apply.');
  if (!cityGiven) notes.push(`No city given, so ${city.name} is used.`);
  const budget = parseBudget(input.budget);
  if (budget === null && clean(input.budget, 40)) notes.push(`"${clean(input.budget, 40)}" is not a budget we can use, so none is set.`);
  if (!city.served) notes.push(`Twiggy has no restaurants in ${city.name}.`);
  if (parsed.other_allergens.length) {
    notes.push(`Menu data has no tag for ${parsed.other_allergens.join(', ')}. Dishes are only blocked when the name mentions it.`);
  }
  return {
    values: {
      diet: diet ?? ('nonveg' as const),
      ...parsed,
      city: city.name,
      lat: city.lat,
      lng: city.lng,
      address: clean(input.address, 200) || defaultAddress(city.name),
      budget,
    },
    notes,
  };
}

interface NewUser extends ProfileInput {
  kind: Profile['kind'];
  email?: string;
  password?: string;
}

export async function createUser(input: NewUser): Promise<{ user: Profile; notes: string[] }> {
  const { values: v, notes } = await normalise(input);
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const rows = await (await db()).query<Profile>(
    `insert into users (kind, name, email, password_hash, diet, allergens, other_allergens, city, address, lat, lng, budget)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (email) do nothing
     returning ${PROFILE_COLUMNS}`,
    [input.kind, clean(input.name, 60) || 'Guest', input.email ?? null, passwordHash, v.diet, v.allergens,
      v.other_allergens, v.city, v.address, v.lat, v.lng, v.budget],
  );
  if (!rows[0]) {
    throw new ToolError('EMAIL_TAKEN', 'There is already an account with this email.', 'Log in instead.');
  }
  return { user: rows[0], notes };
}

export async function updateProfile(user: Profile, input: ProfileInput) {
  // Null means "not given", so it can never loosen a diet or drop an allergy. Only the budget can be cleared with it.
  const merged: ProfileInput = {
    diet: input.diet || user.diet,
    allergens: input.allergens ?? [...user.allergens, ...user.other_allergens],
    city: input.city || user.city,
    address: input.address ?? user.address,
    budget: input.budget === undefined ? user.budget : input.budget,
    name: input.name ?? user.name,
  };
  const { values: v, notes } = await normalise(merged);
  // Moving city without giving a new address must not keep the old one.
  if (v.city !== user.city && !clean(input.address, 200)) v.address = defaultAddress(v.city);
  const rows = await (await db()).query<Profile>(
    `update users set name = $2, diet = $3, allergens = $4, other_allergens = $5, city = $6, address = $7,
       lat = $8, lng = $9, budget = $10, profile_version = profile_version + 1
     where id = $1 returning ${PROFILE_COLUMNS}`,
    [user.id, clean(merged.name, 60) || user.name, v.diet, v.allergens, v.other_allergens, v.city, v.address,
      v.lat, v.lng, v.budget],
  );
  return { user: rows[0], notes };
}

const STRICTER: Diet[] = ['nonveg', 'eggetarian', 'veg', 'jain'];

/**
 * What a user can change by saying it in the chat: one more allergy, or a
 * stricter diet. Taking something off needs the profile form, so nobody can
 * talk Genie out of an allergy.
 */
export async function tightenProfile(userId: string, said: { allergies?: string[]; diet?: Diet }): Promise<Profile> {
  const user = await reloadUser(await db(), userId);
  const before = [...user.allergens, ...user.other_allergens];
  const diet = said.diet && STRICTER.indexOf(said.diet) > STRICTER.indexOf(user.diet) ? said.diet : user.diet;
  const { allergens, other_allergens } = parseAllergens([...(said.allergies ?? []), ...before]);
  const news = [...allergens, ...other_allergens].some((a) => !before.includes(a));
  // An unchanged profile keeps its version, so a preview that is still right stays valid.
  if (!news && diet === user.diet) return user;
  return (await updateProfile(user, { diet, allergens: [...(said.allergies ?? []), ...before] })).user;
}

export async function checkLogin(email: string, password: string): Promise<Profile> {
  const rows = await (await db()).query(
    `select ${PROFILE_COLUMNS}, password_hash from users where email = $1`, [email]);
  const row = rows[0];
  // Hash either way, so the response time does not reveal which emails exist.
  const ok = row?.password_hash
    ? await verifyPassword(password, row.password_hash)
    : (await hashPassword(password), false);
  if (!ok) throw new ToolError('LOGIN_FAILED', 'Wrong email or password.', 'Try again.', {}, 401);
  delete row.password_hash;
  return row as Profile;
}

export async function issueToken(userId: string, kind: 'session' | 'mcp') {
  const token = randomId('tg_', 32);
  const expiresAt = new Date(Date.now() + LIFETIME_DAYS[kind] * DAY);
  await (await db()).query(
    'insert into tokens (token_hash, user_id, kind, expires_at) values ($1, $2, $3, $4)',
    [sha256(token), userId, kind, expiresAt]);
  return { token, expiresAt };
}

export async function revokeToken(token: string): Promise<void> {
  await (await db()).query('delete from tokens where token_hash = $1', [sha256(token)]);
}

/** Cuts off every assistant this user has connected. */
export async function revokeAssistants(userId: string): Promise<number> {
  await (await db()).query('delete from oauth_codes where user_id = $1', [userId]);
  return (await (await db()).query(`delete from tokens where user_id = $1 and kind = 'mcp' returning 1`, [userId])).length;
}

export async function userForToken(token: string): Promise<{ user: Profile; kind: 'session' | 'mcp'; expiresAt: Date } | null> {
  if (!/^tg_[\w-]{43}$/.test(token)) return null;
  const rows = await (await db()).query(
    `select u.*, t.token_kind, t.token_expires_at
     from (select ${PROFILE_COLUMNS} from users) u
     join (select user_id, token_hash, kind as token_kind, expires_at as token_expires_at from tokens) t on t.user_id = u.id
     where t.token_hash = $1 and t.token_expires_at > now()`,
    [sha256(token)]);
  if (!rows[0]) return null;
  const { token_kind, token_expires_at, ...user } = rows[0];
  return { user: user as Profile, kind: token_kind, expiresAt: new Date(token_expires_at) };
}

export async function reloadUser(q: Queryable, userId: string): Promise<Profile> {
  return (await q.query<Profile>(`select ${PROFILE_COLUMNS} from users where id = $1`, [userId]))[0];
}

/** Counts hits in the database, because serverless instances share no memory. */
export async function limitRate(key: string, max: number, windowSeconds: number, message = 'Too many requests.'): Promise<void> {
  const rows = await (await db()).query(
    `insert into rate_limits (key, window_start, hits)
     values ($1, to_timestamp(floor(extract(epoch from now()) / $2) * $2), 1)
     on conflict (key, window_start) do update set hits = rate_limits.hits + 1
     returning hits`,
    [key, windowSeconds]);
  if (rows[0].hits > max) {
    throw new ToolError('RATE_LIMITED', message, `Wait up to ${windowSeconds} seconds and try again.`, {}, 429);
  }
}
