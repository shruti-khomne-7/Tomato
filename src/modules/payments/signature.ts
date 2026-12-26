import { createHmac, timingSafeEqual } from 'node:crypto';

const TOLERANCE_SECONDS = 5 * 60;
const HEADER = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i;

export function signPayload(secret: string, timestamp: number, rawBody: Buffer): Buffer {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
}

/**
 * Returns why the signature is not acceptable, or null when it is good.
 * The timestamp is part of what is signed, so it cannot be changed to pass as recent.
 */
export function signatureProblem(
  header: unknown,
  rawBody: Buffer,
  secret: string,
  nowSeconds = Date.now() / 1000,
): string | null {
  const match = typeof header === 'string' ? HEADER.exec(header.trim()) : null;
  const [, time, signature] = match ?? [];
  if (time === undefined || signature === undefined) return 'missing or malformed header';

  const timestamp = Number(time);
  const expected = signPayload(secret, timestamp, rawBody);
  // Takes the same time wherever the first difference is, so it gives no hints.
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return 'wrong signature';
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) return 'timestamp outside 5 minutes';
  return null;
}
