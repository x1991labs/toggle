import { describe, expect, it } from 'vitest';
import { computeBucket, murmur3_32, ROLLOUT_SCALE } from '../src/hash.ts';

describe('murmur3_32', () => {
  it('matches pinned standard MurmurHash3-x86-32 vectors', () => {
    expect(murmur3_32('', 0)).toBe(0);
    expect(murmur3_32('hello', 0)).toBe(0x248bfa47);
    expect(murmur3_32('The quick brown fox jumps over the lazy dog', 0)).toBe(0x2e4ff723);
    expect(murmur3_32('hello', 1)).toBe(0xbb4abcad);
  });

  it('handles multibyte UTF-8 deterministically', () => {
    const a = murmur3_32('user:üñîçødé:42');
    const b = murmur3_32('user:üñîçødé:42');
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(2 ** 32);
  });
});

describe('computeBucket', () => {
  it('always returns an integer in [0, 99999] and stays pinned across calls', () => {
    const b1 = computeBucket('new-checkout', 'salt-v1', 'user_123');
    const b2 = computeBucket('new-checkout', 'salt-v1', 'user_123');
    expect(b1).toBe(b2);
    expect(Number.isInteger(b1)).toBe(true);
    expect(b1).toBeGreaterThanOrEqual(0);
    expect(b1).toBeLessThan(ROLLOUT_SCALE);
  });

  it('produces uniform distribution across 10,000 keys (~50% under 50,000)', () => {
    let underHalf = 0;
    const total = 10_000;
    for (let i = 0; i < total; i++) {
      if (computeBucket('rollout-flag', 'env-prod-salt', `user_${i}`) < 50_000) {
        underHalf++;
      }
    }
    expect(underHalf).toBeGreaterThan(4750);
    expect(underHalf).toBeLessThan(5250);
  });

  it('isolates buckets across different flags or salts', () => {
    const bFlagA = computeBucket('flag-a', 'salt', 'user_1');
    const bFlagB = computeBucket('flag-b', 'salt', 'user_1');
    const bSalt2 = computeBucket('flag-a', 'salt-2', 'user_1');
    expect(new Set([bFlagA, bFlagB, bSalt2]).size).toBe(3);
  });
});
