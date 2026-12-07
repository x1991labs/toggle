/**
 * Pure-JS MurmurHash3-x86-32 over UTF-8 bytes.
 *
 * Bucketing uses this hash exclusively so Node, Cloudflare Workers, and
 * browsers always assign the exact same user key to the exact same bucket.
 */

const encoder = new TextEncoder();

export const ROLLOUT_SCALE = 100_000;

/**
 * Standard MurmurHash3-x86-32 returning an unsigned 32-bit integer.
 */
export function murmur3_32(input: string, seed = 0): number {
  const data = encoder.encode(input);
  const len = data.length;
  const nblocks = len >>> 2;

  let h1 = seed >>> 0;
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;

  for (let i = 0; i < nblocks; i++) {
    const offset = i << 2;
    let k1 =
      (data[offset]! & 0xff) |
      ((data[offset + 1]! & 0xff) << 8) |
      ((data[offset + 2]! & 0xff) << 16) |
      ((data[offset + 3]! & 0xff) << 24);

    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);

    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) | 0;
  }

  const tail = nblocks << 2;
  let k1 = 0;
  switch (len & 3) {
    case 3:
      k1 ^= (data[tail + 2]! & 0xff) << 16;
    // fallthrough
    case 2:
      k1 ^= (data[tail + 1]! & 0xff) << 8;
    // fallthrough
    case 1:
      k1 ^= data[tail]! & 0xff;
      k1 = Math.imul(k1, c1);
      k1 = (k1 << 15) | (k1 >>> 17);
      k1 = Math.imul(k1, c2);
      h1 ^= k1;
  }

  h1 ^= len;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  return h1 >>> 0;
}

/**
 * Computes a deterministic integer bucket in [0, 99999] for percentage rollouts.
 */
export function computeBucket(flagKey: string, salt: string, bucketKey: string): number {
  const hash = murmur3_32(`${flagKey}:${salt}:${bucketKey}`, 0);
  return hash % ROLLOUT_SCALE;
}
