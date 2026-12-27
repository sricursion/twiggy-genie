import allergenData from '../data/allergens.json';
import cityNames from '../data/city_names.json';
import { db } from './db';
import { ToolError } from './errors';
import type { Diet } from './policy';
import { singular, words } from './text';

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}]/gu, '');

export function parseDiet(value: unknown): Diet | null {
  const key = letters(String(value ?? ''));
  if (!key) return null;
  if (key.startsWith('jain')) return 'jain';
  if (key.startsWith('egg') || key.startsWith('ovo')) return 'eggetarian';
  if (key.startsWith('non')) return 'nonveg';
  if (key.startsWith('veg') || key === 'pureveg') return 'veg';
  if (key === 'any' || key === 'none' || key === 'all') return 'nonveg';
  throw new ToolError('UNKNOWN_DIET', `"${String(value).slice(0, 40)}" is not a diet we know.`,
    'Use veg, jain, eggetarian or nonveg.', {}, 400);
}

/**
 * Maps what people type ("nuts", "Milk", "tree-nut") to the tags used in the
 * menu data. Terms with no matching tag are kept, not dropped.
 */
export function parseAllergens(value: unknown): { allergens: string[]; other_allergens: string[] } {
  const list: unknown[] = typeof value === 'string' ? value.split(/[,;]| and /) : Array.isArray(value) ? value : value == null ? [] : [value];
  const tags = new Set<string>();
  const other = new Set<string>();
  const lookup = (key: string) =>
    allergenData.tags.filter((t) => letters(t.tag) === key || t.also.includes(key)).map((t) => t.tag);

  for (const item of list.slice(0, 30)) {
    // Guessing at an unknown format could lose an allergy, so say no instead.
    if (item && typeof item === 'object') {
      throw new ToolError('UNKNOWN_ALLERGENS', 'Allergens must be a list of words.', 'Send for example ["peanut", "dairy"].', {}, 400);
    }
    const term = String(item).trim().slice(0, 40);
    const whole = singular(letters(term));
    if (!whole || ['none', 'no', 'nil', 'na', 'nothing'].includes(whole)) continue;
    let found = lookup(whole);
    if (!found.length) found = words(term).flatMap(lookup);
    if (found.length) found.forEach((tag) => tags.add(tag));
    else other.add(term.toLowerCase());
    const extra = new Map<string, string[]>(Object.entries(allergenData.also_avoid));
    extra.get(whole)?.forEach((w) => other.add(w));
  }
  return { allergens: [...tags].sort(), other_allergens: [...other].sort() };
}

export function parseBudget(value: unknown): number | null {
  if (value == null || value === '') return null;
  const amount = Math.floor(Number(String(value).replace(/[₹,\s]|rupees?|rs\.?|inr|\/-/gi, '')));
  return Number.isFinite(amount) && amount > 0 && amount < 1_000_000 ? amount : null;
}

export interface City { name: string; lat: number | null; lng: number | null; served: boolean }

export async function servedCities(): Promise<City[]> {
  const rows = await (await db()).query('select name, lat, lng from cities order by name');
  return rows.map((row) => ({ ...row, served: true }) as City);
}

export async function resolveCity(value: unknown): Promise<City> {
  const cities = await servedCities();
  const typed = String(value ?? '').trim().slice(0, 60);
  const plain = typed.toLowerCase().replace(/[^\p{L} ]/gu, '').trim();
  const name = new Map<string, string>(Object.entries(cityNames)).get(plain) ?? plain;
  const match = cities.find((c) => c.name.toLowerCase() === name.toLowerCase());
  return match ?? { name: typed, lat: null, lng: null, served: false };
}

export const defaultAddress = (city: string) => `City centre, ${city}`;
