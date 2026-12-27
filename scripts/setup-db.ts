import { db } from '../lib/db';
import { setupDatabase } from '../lib/setup';
import { seedDemoUsers } from '../lib/demo';

const database = await db();
const counts = await setupDatabase(database);
await seedDemoUsers();
console.log(`Database ready: ${counts.restaurants} restaurants, ${counts.dishes} dishes`);
await database.close();
