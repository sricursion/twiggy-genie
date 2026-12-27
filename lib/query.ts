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
  max_price?: number;
  max_eta_minutes?: number;
}

const SAME_AS = new Map<string, string>(Object.entries(data.same_as));
const MINUTES = /(\d+)\s*-?\s*min(?:ute)?s?\b/i;
const PRICE = /(?:\b(?:under|below|within|up ?to|max(?:imum)?|(?:less|(?:not?|no) more) than)|₹|\brs\.?|\binr)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)|(\d[\d,]*)\s*(?:rs\b|rupees?\b|inr\b|ke andar\b|se kam\b|tak\b)/i;

/**
 * Assistants often put a whole wish into `query`: "light jain lunch", "gluten
 * free", "spicy under 300 in 30 minutes". Those words are on no menu, so matching them
 * against names would find nothing. This turns them into filters.
 */
export function readQuery(query: string): Reading {
  const reading: Reading = { names: [] };
  const list = words(query
    .replace(MINUTES, (_, minutes) => { reading.max_eta_minutes = Number(minutes); return ' '; })
    .replace(PRICE, (_, after, before) => { reading.max_price = Number((after ?? before).replaceAll(',', '')); return ' '; }));
  const without = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const word = list[i];
    const next = list[i + 1];
    // "2 masala dosa", "dosa for 2". In "Dosa Junction 7" the number belongs to the name.
    if (/^\d+$/.test(word) && (i === 0 || data.generic.includes(list[i - 1]))) continue;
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
    else if (!data.generic.includes(word)) reading.names.push(SAME_AS.get(word) ?? word);
  }
  if (without.size) reading.without = [...without];
  return reading;
}
