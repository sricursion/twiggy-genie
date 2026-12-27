import { readFile } from 'node:fs/promises';
import type { Database } from './db';

const read = async (name: string) => JSON.parse(await readFile(`data/${name}.json`, 'utf8'));

/** Creates the tables and loads the dataset. Running it again changes nothing. */
export async function setupDatabase(database: Database) {
  const schema = await readFile('db/schema.sql', 'utf8');
  for (const statement of schema.replace(/^\s*--.*$/gm, '').split(/;\s*$/m)) {
    if (statement.trim()) await database.query(statement);
  }
  const restaurants = await read('restaurants');
  const dishes = await read('dishes');
  const known = new Set((await read('allergens')).tags.map((t: any) => t.tag));
  for (const dish of dishes) {
    for (const tag of dish.allergens) {
      if (!known.has(tag)) throw new Error(`${dish.id} has an allergen tag we do not handle: ${tag}`);
    }
  }

  await database.tx(async (q) => {
    // The reference point of a city is the centre of its restaurants.
    await q.query(
      `insert into cities (name, lat, lng)
       select city, avg(lat), avg(lng)
       from jsonb_to_recordset($1::jsonb) as r(city text, lat float8, lng float8)
       group by city
       on conflict (name) do update set lat = excluded.lat, lng = excluded.lng`,
      [JSON.stringify(restaurants)],
    );
    await q.query(
      `insert into restaurants
       select id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
       from jsonb_populate_recordset(null::restaurants, $1::jsonb)
       on conflict (id) do update set
         name = excluded.name, city = excluded.city, cuisine = excluded.cuisine,
         description = excluded.description, lat = excluded.lat, lng = excluded.lng,
         rating = excluded.rating, open_hours = excluded.open_hours,
         is_open = excluded.is_open, price_band = excluded.price_band`,
      [JSON.stringify(restaurants)],
    );
    await q.query(
      `insert into dishes
       select id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
       from jsonb_populate_recordset(null::dishes, $1::jsonb)
       on conflict (id) do update set
         restaurant_id = excluded.restaurant_id, name = excluded.name, veg_type = excluded.veg_type,
         jain_friendly = excluded.jain_friendly, spice_level = excluded.spice_level,
         allergens = excluded.allergens, price = excluded.price,
         prep_minutes = excluded.prep_minutes, rating = excluded.rating`,
      [JSON.stringify(dishes)],
    );
  });
  return { restaurants: restaurants.length, dishes: dishes.length };
}
