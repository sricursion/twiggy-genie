import { db } from './db';
import { createUser } from './auth';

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
