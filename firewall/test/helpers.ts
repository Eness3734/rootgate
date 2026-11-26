import { generateKeyPairSigner, isAddress, type Address } from '@solana/kit';
import type { FetchedPage } from '../src/fetch-page.js';

export async function newAddress(): Promise<Address> {
  return (await generateKeyPairSigner()).address;
}

export async function newAddresses(n: number): Promise<Address[]> {
  return Promise.all(Array.from({ length: n }, newAddress));
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** A valid address with the same first and last 4 characters as `a` but a different middle. */
export function lookalikeOf(a: Address): Address {
  const mid = Math.floor(a.length / 2);
  for (const c of BASE58) {
    if (c === a[mid]) continue;
    const candidate = a.slice(0, mid) + c + a.slice(mid + 1);
    if (isAddress(candidate)) return candidate;
  }
  throw new Error('could not build a lookalike');
}

export function page(overrides: Partial<FetchedPage> & { url: string }): FetchedPage {
  return {
    finalUrl: overrides.url,
    status: 200,
    contentType: 'text/html',
    content: '',
    ...overrides,
  };
}
