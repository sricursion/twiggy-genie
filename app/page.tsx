import { Shop } from '@/components/Shop';
import { Welcome } from '@/components/Welcome';
import { servedCities } from '@/lib/profile';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const [user, cities] = await Promise.all([currentUser(), servedCities()]);
  const names = cities.map((c) => c.name);
  return user ? <Shop user={user} cities={names} /> : <Welcome cities={names} />;
}
