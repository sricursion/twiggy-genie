import { db } from '@/lib/db';
import { open } from '@/lib/http';

export const dynamic = 'force-dynamic';

export const GET = open(async () => {
  const [counts] = await (await db()).query(
    'select (select count(*)::int from restaurants) as restaurants, (select count(*)::int from dishes) as dishes');
  return { ok: true, ...counts };
});
