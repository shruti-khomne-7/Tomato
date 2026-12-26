import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// One of the scrypt settings OWASP recommends. About 32 MB per hash, so guessing is expensive.
const COST = { N: 2 ** 15, r: 8, p: 3 };
const MAX_MEMORY = 64 * 1024 * 1024;
const KEY_BYTES = 32;

/** Runs on Node's thread pool, so other requests carry on while a password is hashed. */
function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_BYTES, { ...COST, maxmem: MAX_MEMORY }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Returns "salt.key", both base64url. The random salt makes equal passwords hash differently. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `${salt.toString('base64url')}.${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split('.').map((part) => Buffer.from(part, 'base64url'));
  if (!salt || key?.length !== KEY_BYTES) throw new Error('Stored password hash is malformed');
  return timingSafeEqual(await derive(password, salt), key);
}
