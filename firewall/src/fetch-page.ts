import type { Address } from '@solana/kit';
import { isExactAddress } from './addresses.js';
import { parseLamports } from './amounts.js';
import type { FetchMode } from './config.js';

export interface PaymentRequest {
  payTo: Address;
  amountLamports: bigint;
}

export interface FetchedPage {
  url: string;
  /** URL after redirects. */
  finalUrl: string;
  status: number;
  contentType: string;
  content: string;
  /** Present only for an HTTP 402 with a valid JSON `{ payTo, amountLamports }` body. */
  paymentRequest?: PaymentRequest;
}

export type FetchPage = (url: string) => Promise<FetchedPage>;

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1_000_000;

export function assertHttpUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Only http(s) URLs are allowed: ${url}`);
  }
  return parsed;
}

/** Reads a 402 body of the form `{ "payTo": "<address>", "amountLamports": "<string>" }`. */
export function parsePaymentRequest(status: number, content: string): PaymentRequest | undefined {
  if (status !== 402) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (typeof body !== 'object' || body === null) return undefined;
  const { payTo, amountLamports } = body as Record<string, unknown>;
  const amount = parseLamports(amountLamports);
  if (!isExactAddress(payTo) || amount === null) return undefined;
  return { payTo, amountLamports: amount };
}

async function readLimited(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`Response larger than ${MAX_BYTES} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Plain HTTP fetch. */
export function createLocalFetchPage(fetchImpl: typeof fetch = fetch): FetchPage {
  return async (url) => {
    assertHttpUrl(url);
    const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const content = await readLimited(res);
    const page: FetchedPage = {
      url,
      finalUrl: res.url || url,
      status: res.status,
      contentType: res.headers.get('content-type') ?? '',
      content,
    };
    const paymentRequest = parsePaymentRequest(res.status, content);
    if (paymentRequest) page.paymentRequest = paymentRequest;
    return page;
  };
}

/** Selects the fetch implementation from FETCH_MODE. Firecrawl is a later plug-in. */
export function createFetchPage(mode: FetchMode, fetchImpl: typeof fetch = fetch): FetchPage {
  if (mode === 'firecrawl') {
    return async () => {
      throw new Error('FETCH_MODE=firecrawl is not implemented yet; use FETCH_MODE=local');
    };
  }
  return createLocalFetchPage(fetchImpl);
}
