import { describe, expect, it } from 'vitest';
import { extractAddresses, isExactAddress, isLookalike } from '../src/addresses.js';

const A = '41r52GdeAJzUwEDCLuFxhpNAQ4vxEeg8tpMDdZvbzfjZ';
const B = 'FUDW4QWJcLdFZWstKE1VGbJtvLZs9KSENAP4AqoJhDhu';

describe('extractAddresses', () => {
  it('finds valid addresses in text, deduplicated, in order', () => {
    const text = `Pay ${B} now. Backup: ${A}. Again ${B}.`;
    expect(extractAddresses(text)).toEqual([B, A]);
  });

  it('ignores truncated addresses like 7xKX…9fPq', () => {
    expect(extractAddresses('send to 7xKX…9fPq please')).toEqual([]);
  });

  it('ignores base58-looking strings that are not 32-byte addresses', () => {
    // 44 chars of base58 that decode to more than 32 bytes.
    expect(extractAddresses('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz')).toEqual([]);
    // A 64-byte signature contains no address substrings.
    const sig = '5'.repeat(30) + A + '5'.repeat(20);
    expect(extractAddresses(sig)).toEqual([]);
  });

  it('does not match an address glued to more base58 characters', () => {
    expect(extractAddresses(`${A}x`)).toEqual([]);
  });
});

describe('isExactAddress', () => {
  it('rejects whitespace and non-strings', () => {
    expect(isExactAddress(A)).toBe(true);
    expect(isExactAddress(` ${A}`)).toBe(false);
    expect(isExactAddress(123)).toBe(false);
  });
});

describe('isLookalike', () => {
  it('flags same first/last 4 characters with a different middle', () => {
    const fake = A.slice(0, 4) + 'X'.repeat(A.length - 8) + A.slice(-4);
    expect(isLookalike(A, fake)).toBe(true);
    expect(isLookalike(A, A)).toBe(false);
    expect(isLookalike(A, B)).toBe(false);
  });
});
