import { words } from './text';

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];
export type VegType = 'veg' | 'egg' | 'nonveg';

/** Orders above this many rupees need a second, explicit go-ahead. */
export const HIGH_VALUE_LIMIT = 2000;
/** Treat going over the user's own budget the same way. */
export const BUDGET_NEEDS_ACK = true;

export interface Profile {
  id: string;
  kind: 'member' | 'guest' | 'eval';
  name: string;
  email: string | null;
  diet: Diet;
  allergens: string[];
  /** Allergens the user named that the menu data has no tag for. */
  other_allergens: string[];
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  budget: number | null;
  profile_version: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface Block {
  code: 'ALLERGEN_BLOCKED' | 'DIET_BLOCKED';
  reason: string;
}

const ALLOWED: Record<Diet, VegType[]> = {
  veg: ['veg'],
  jain: ['veg'],
  eggetarian: ['veg', 'egg'],
  nonveg: ['veg', 'egg', 'nonveg'],
};
const DIET_LABEL: Record<Diet, string> = {
  veg: 'vegetarian',
  jain: 'Jain',
  eggetarian: 'eggetarian',
  nonveg: 'non-vegetarian',
};
const TYPE_LABEL: Record<VegType, string> = { veg: 'vegetarian', egg: 'made with egg', nonveg: 'non-vegetarian' };

export const allergenLabel = (tag: string) => tag.replaceAll('_', ' ');

/**
 * The one place that decides whether a user may eat a dish. Search, menus,
 * the cart, the preview and the final order all call it. An empty list means
 * the dish is allowed. Nothing a caller sends can switch it off.
 */
export function checkDish(dish: Dish, user: Pick<Profile, 'diet' | 'allergens' | 'other_allergens'>): Block[] {
  const blocks: Block[] = [];
  const hits = dish.allergens.filter((tag) => user.allergens.includes(tag));
  const nameWords = words(dish.name);
  const named = user.other_allergens.filter((term) => words(term).some((w) => nameWords.includes(w)));
  if (hits.length || named.length) {
    const list = [...hits.map(allergenLabel), ...named].join(' and ');
    blocks.push({ code: 'ALLERGEN_BLOCKED', reason: `contains ${list}, which is on your allergy list` });
  }
  if (!ALLOWED[user.diet].includes(dish.veg_type)) {
    blocks.push({ code: 'DIET_BLOCKED', reason: `is ${TYPE_LABEL[dish.veg_type]} and your diet is ${DIET_LABEL[user.diet]}` });
  } else if (user.diet === 'jain' && !dish.jain_friendly) {
    blocks.push({ code: 'DIET_BLOCKED', reason: 'is not marked Jain-friendly and your diet is Jain' });
  }
  return blocks;
}

/** Why this total needs a second yes. Empty means the confirmation id is enough. */
export function acknowledgementReasons(total: number, budget: number | null): string[] {
  const reasons: string[] = [];
  if (total > HIGH_VALUE_LIMIT) reasons.push(`the total of ₹${total} is above ₹${HIGH_VALUE_LIMIT}`);
  if (BUDGET_NEEDS_ACK && budget !== null && total > budget) {
    reasons.push(`the total of ₹${total} is ₹${total - budget} over your budget of ₹${budget}`);
  }
  return reasons;
}
