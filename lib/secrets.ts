import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const sha256Base64url = (value: string) => createHash('sha256').update(value).digest('base64url');

export const randomId = (prefix: string, bytes: number) =>
  prefix + randomBytes(bytes).toString('base64url');

/** Short codes that people read out: no 0/O or 1/I. */
export function shortCode(length: number): string {
  const letters = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  return [...randomBytes(length)].map((b) => letters[b % letters.length]).join('');
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password.normalize('NFKC'), salt, 32);
  return `${salt.toString('base64url')}.${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split('.').map((part) => Buffer.from(part, 'base64url'));
  return timingSafeEqual(await derive(password.normalize('NFKC'), salt, 32), key);
}
