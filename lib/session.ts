import { cookies } from 'next/headers';
import { userForToken } from './auth';
import { SESSION_COOKIE } from './http';
import type { Profile } from './policy';

/** The signed-in user for a page, or null. */
export async function currentUser(): Promise<Profile | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? (await userForToken(token))?.user ?? null : null;
}
