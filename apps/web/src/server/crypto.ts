import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './env.ts';

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hmacHex(key: string | Uint8Array, input: string): string {
  return createHmac('sha256', key).update(input).digest('hex');
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

export function derivedSecret(purpose: string): Buffer {
  return createHmac('sha256', config.signingSecret).update(`toggle:${purpose}`).digest();
}
