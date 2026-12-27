import { searchRestaurants } from './catalog';
import { db } from './db';
import { usualOrders } from './orders';
import type { Profile } from './policy';
import { localTime } from './time';

// What people tend to want, by time of day. First match that has open
// restaurants in the user's city wins.
const BY_MEAL: Record<string, string[]> = {
  'breakfast time': ['South Indian', 'Healthy'],
  'lunch time': ['Biryani', 'North Indian', 'Healthy'],
  'snack time': ['Street Food', 'Desserts'],
  'dinner time': ['North Indian', 'Biryani', 'Chinese'],
  'late night': ['Desserts', 'Street Food', 'Biryani'],
};

export interface Weather { text: string; wet: boolean; degrees: number }

/** Current weather for the city, from Open-Meteo. Only the city's own coordinates are sent. */
export async function cityWeather(city: string): Promise<Weather | null> {
  const [place] = await (await db()).query('select lat, lng from cities where name = $1', [city]);
  if (!place) return null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${place.lat.toFixed(2)}&longitude=${place.lng.toFixed(2)}&current=temperature_2m,precipitation`;
    const response = await fetch(url, { signal: AbortSignal.timeout(1500), next: { revalidate: 1800 } } as RequestInit);
    const { current } = await response.json();
    const degrees = Math.round(current.temperature_2m);
    const wet = current.precipitation > 0;
    return { text: `${degrees}°C${wet ? ' and raining' : ''}`, wet, degrees };
  } catch {
    return null;
  }
}

type Filters = Parameters<typeof searchRestaurants>[1];

/** What suits the weather, most fitting first. */
export function forWeather({ wet, degrees }: Weather): { why: string; tries: Filters[] } {
  if (wet) return { why: 'so something hot and crisp', tries: [{ cuisine: 'Street Food', min_spice: 2 }, { min_spice: 3 }] };
  if (degrees >= 26) return { why: 'so something light', tries: [{ cuisine: 'Healthy', max_spice: 2 }, { max_spice: 1 }] };
  if (degrees <= 20) return { why: 'so something warm and spicy', tries: [{ min_spice: 4 }, { min_spice: 3 }] };
  return { why: 'good weather for street food', tries: [{ cuisine: 'Street Food' }, {}] };
}

/** Up to four ready-made requests, each backed by a dish this user can order now. */
export async function suggestions(user: Profile) {
  const [weather, usual] = await Promise.all([cityWeather(user.city), usualOrders(user)]);
  const { meal } = localTime();
  const ideas: { text: string; why: string }[] = [];
  const best = async (filters: Filters) => {
    const found: any = await searchRestaurants(user, { max_price: user.budget ?? undefined, limit: 1, ...filters });
    return found.restaurants[0]?.dishes[0] as { name: string; price: number; eta_minutes: number } | undefined;
  };
  const pick = async (why: string, tries: Filters[]) => {
    for (const filters of tries) {
      const dish = await best(filters);
      const name = dish?.name.replace(/ \([^)]*\)$/, '');
      if (!dish || ideas.some((i) => i.text.includes(name!))) continue;
      ideas.push({ text: `Order ${name}`, why: `${why}: ₹${dish.price}, ${dish.eta_minutes} min` });
      return;
    }
  };

  if (usual[0]) ideas.push({ text: `My usual from ${usual[0].restaurant}`, why: `${usual[0].name}, ordered ${usual[0].times === 1 ? 'once' : `${usual[0].times} times`}` });
  if (weather) {
    const { why, tries } = forWeather(weather);
    await pick(`${weather.text}, ${why}`, tries);
  }
  await pick(meal[0].toUpperCase() + meal.slice(1), BY_MEAL[meal].map((cuisine) => ({ cuisine })));
  const spicy = await best({ min_spice: 3 });
  if (spicy) {
    const limit = Math.min(Math.ceil(spicy.price / 50) * 50, user.budget ?? Infinity);
    ideas.push({ text: `Bhai, kuch teekha khilao ${limit} ke andar`, why: 'Hinglish works, and so does हिन्दी' });
  }
  if (ideas.length < 4) await pick('Quickest near you', [{ sort_by: 'eta' }]);
  if (ideas.length < 4) await pick('Cheapest near you', [{ sort_by: 'price' }]);
  return { meal, city: user.city, weather: weather?.text ?? null, ideas: ideas.slice(0, 4) };
}
