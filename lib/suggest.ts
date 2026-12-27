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

export interface Weather { text: string; wet: boolean; hot: boolean; cold: boolean }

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
    return { text: `${degrees}°C${wet ? ' and raining' : ''}`, wet, hot: degrees >= 33, cold: degrees <= 16 };
  } catch {
    return null;
  }
}

/** Up to four ready-made requests, each backed by a dish this user can order now. */
export async function suggestions(user: Profile) {
  const [weather, usual] = await Promise.all([cityWeather(user.city), usualOrders(user)]);
  const { meal } = localTime();
  const ideas: { text: string; why: string }[] = [];
  if (usual[0]) ideas.push({ text: `My usual from ${usual[0].restaurant}`, why: `${usual[0].name}, ordered ${usual[0].times === 1 ? 'once' : `${usual[0].times} times`}` });

  const price = user.budget ?? undefined;
  const pick = async (why: string, filters: Parameters<typeof searchRestaurants>[1]) => {
    const found: any = await searchRestaurants(user, { max_price: price, limit: 1, ...filters });
    const best = found.restaurants[0]?.dishes[0];
    const name = best?.name.replace(/ \([^)]*\)$/, '');
    if (best && !ideas.some((i) => i.text.includes(name))) ideas.push({ text: `Order ${name}`, why: `${why}: ₹${best.price}, ${best.eta_minutes} min` });
  };
  if (weather?.wet) await pick(`${weather.text} in ${user.city}`, { cuisine: 'Street Food', min_spice: 2 });
  else if (weather?.hot) await pick(`${weather.text} in ${user.city}`, { cuisine: 'Healthy', max_spice: 2 });
  else if (weather?.cold) await pick(`${weather.text} in ${user.city}`, { min_spice: 4 });
  for (const cuisine of BY_MEAL[meal]) {
    if (ideas.length >= 3) break;
    await pick(meal[0].toUpperCase() + meal.slice(1), { cuisine });
  }
  await pick('Best rated near you', {});
  await pick('Quickest near you', { sort_by: 'eta' });
  await pick('Cheapest near you', { sort_by: 'price' });
  return { meal, weather: weather?.text ?? null, ideas: ideas.slice(0, 4) };
}
