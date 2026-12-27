import data from '../data/query_words.json';
import { parseAllergens } from './profile';
import { words } from './text';

export interface Reading {
  /** Words that can name a dish, a cuisine or a restaurant. */
  names: string[];
  /** What the other words ask for, as filters. */
  veg_only?: true;
  jain_only?: true;
  min_spice?: number;
  max_spice?: number;
  without?: string[];
}

/**
 * Assistants often put a whole wish into `query`: "light jain lunch", "gluten
 * free", "something spicy". Those words are on no menu, so matching them
 * against names would find nothing. This turns them into filters.
 */
export function readQuery(query: string): Reading {
  const list = words(query);
  const reading: Reading = { names: [] };
  const without = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const word = list[i];
    const next = list[i + 1];
    if (data.negation.includes(word)) {
      // "non veg", "not too spicy", "no peanut"
      const j = list.findIndex((w, at) => at > i && !data.generic.includes(w));
      if (j < 0) continue;
      if (data.spicy.includes(list[j])) reading.max_spice = 2;
      else if (!data.veg.includes(list[j])) parseAllergens(list[j]).allergens.forEach((tag) => without.add(tag));
      i = j;
    } else if (next === 'free') {
      parseAllergens(word).allergens.forEach((tag) => without.add(tag));
      i++;
    } else if (data.veg.includes(word)) reading.veg_only = true;
    else if (data.jain.includes(word)) reading.jain_only = true;
    else if (data.spicy.includes(word)) reading.min_spice = 3;
    else if (data.mild.includes(word)) reading.max_spice = 2;
    else if (!data.generic.includes(word)) reading.names.push((data.same_as as Record<string, string>)[word] ?? word);
  }
  if (without.size) reading.without = [...without];
  return reading;
}
