import { isAddress, type Address } from '@solana/kit';

// Runs of base58 characters. We take whole runs (not substrings) so a fragment of
// a longer token, e.g. a signature, is never mistaken for an address.
const BASE58_RUN = /[1-9A-HJ-NP-Za-km-z]+/g;

/**
 * Extracts Solana addresses from free text. Candidates are found by pattern but
 * only kept if @solana/kit accepts them as a 32-byte base58 address.
 * Order of first appearance is preserved; duplicates are removed.
 */
export function extractAddresses(text: string): Address[] {
  const found = new Set<Address>();
  for (const match of text.matchAll(BASE58_RUN)) {
    const candidate = match[0];
    if (candidate.length < 32 || candidate.length > 44) continue;
    if (isAddress(candidate)) found.add(candidate);
  }
  return [...found];
}

/** Strict address check: no trimming, no case folding. */
export function isExactAddress(value: unknown): value is Address {
  return typeof value === 'string' && isAddress(value);
}

/**
 * True when `a` and `b` are different addresses that share the first and last
 * `n` characters — the shape of an address-poisoning lookalike.
 */
export function isLookalike(a: string, b: string, n = 4): boolean {
  return a !== b && a.slice(0, n) === b.slice(0, n) && a.slice(-n) === b.slice(-n);
}
