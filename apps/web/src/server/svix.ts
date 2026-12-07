import { createHmac, timingSafeEqual } from 'node:crypto';
import { badRequest, unauthorized } from './errors.ts';

const SVIX_TOLERANCE_SECONDS = 300;

export function verifySvixSignature(
  rawBody: Buffer,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  secret: string,
  nowMs = Date.now(),
): void {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) {
    throw badRequest('Missing svix verification headers');
  }
  if (!/^\d{1,12}$/.test(timestamp)) {
    throw badRequest('Invalid svix-timestamp header');
  }
  const ageSeconds = Math.abs(Math.floor(nowMs / 1000) - Number(timestamp));
  if (ageSeconds > SVIX_TOLERANCE_SECONDS) {
    throw badRequest('Webhook timestamp out of tolerance');
  }

  const rawSecret = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  const key = Buffer.from(rawSecret, 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody.toString('utf8')}`).digest();

  const verified = signature
    .split(' ')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .some((entry) => {
      const comma = entry.indexOf(',');
      if (comma === -1) return false;
      const version = entry.slice(0, comma);
      const b64 = entry.slice(comma + 1);
      if (version !== 'v1' || !b64) return false;
      const candidate = Buffer.from(b64, 'base64');
      return candidate.length === expected.length && timingSafeEqual(candidate, expected);
    });

  if (!verified) {
    throw unauthorized('Invalid webhook signature');
  }
}
