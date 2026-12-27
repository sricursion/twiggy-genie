import { createUser, updateProfile } from './auth';
import { clearCart, dropBlocked } from './cart';
import { db } from './db';
import type { Profile } from './policy';

/** Logins printed in the README so that anyone can try the app. */
export const DEMO_USERS = [
  { name: 'Asha', email: 'asha@demo.twiggy', password: 'twiggy-demo-asha', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 },
  { name: 'Rohan', email: 'rohan@demo.twiggy', password: 'twiggy-demo-rohan', diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 800 },
  { name: 'Meera', email: 'meera@demo.twiggy', password: 'twiggy-demo-meera', diet: 'jain', allergens: ['gluten'], city: 'Delhi', budget: 400 },
];

export async function seedDemoUsers() {
  for (const user of DEMO_USERS) {
    const [exists] = await (await db()).query('select 1 from users where email = $1', [user.email]);
    if (!exists) await createUser({ kind: 'member', ...user });
  }
}

/**
 * Anyone can use these accounts, so each login puts back the profile the README
 * promises and clears what an earlier visitor left more than an hour ago.
 */
export async function resetDemoUser(user: Profile): Promise<Profile> {
  const demo = DEMO_USERS.find((d) => d.email === user.email);
  if (!demo) return user;
  const database = await db();
  await database.query(`delete from chat_messages where user_id = $1 and created_at < now() - interval '1 hour'`, [user.id]);
  const [{ recent }] = await database.query(
    `select count(*) filter (where added_at > now() - interval '1 hour')::int as recent from cart_items where user_id = $1`, [user.id]);
  if (!recent) await clearCart(user);
  const { name, diet, allergens, city, budget } = demo;
  const same = user.name === name && user.diet === diet && user.city === city && user.budget === budget
    && user.allergens.join() === allergens.join() && !user.other_allergens.length;
  if (same) return user;
  const { user: reset } = await updateProfile(user, { name, diet, allergens, city, budget, address: '' });
  await dropBlocked(reset);
  return reset;
}
