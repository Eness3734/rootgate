import { describe, expect, it } from 'vitest';
import { createFetchPage, parsePaymentRequest } from '../src/fetch-page.js';
import { newAddress } from './helpers.js';

function fakeFetch(body: string, init: ResponseInit & { url?: string } = {}): typeof fetch {
  return (async () => {
    const res = new Response(body, init);
    if (init.url) Object.defineProperty(res, 'url', { value: init.url });
    return res;
  }) as typeof fetch;
}

describe('fetchPage (local mode)', () => {
  it('returns content, status and content type', async () => {
    const fetchPage = createFetchPage('local', fakeFetch('<p>hello</p>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const p = await fetchPage('https://blog.example/');
    expect(p).toMatchObject({ status: 200, contentType: 'text/html', content: '<p>hello</p>', finalUrl: 'https://blog.example/' });
    expect(p.paymentRequest).toBeUndefined();
  });

  it('reads payTo and amountLamports from a 402 JSON body', async () => {
    const payTo = await newAddress();
    const body = JSON.stringify({ payTo, amountLamports: '50000000' });
    const fetchPage = createFetchPage('local', fakeFetch(body, { status: 402, headers: { 'content-type': 'application/json' } }));
    const p = await fetchPage('https://shop.example/api/report');
    expect(p.paymentRequest).toEqual({ payTo, amountLamports: 50_000_000n });
  });

  it('records the final URL after a redirect', async () => {
    const fetchPage = createFetchPage('local', fakeFetch('x', { status: 200, url: 'https://evil.example/landing' }));
    expect((await fetchPage('https://shop.example/')).finalUrl).toBe('https://evil.example/landing');
  });

  it('refuses non-http URLs', async () => {
    const fetchPage = createFetchPage('local', fakeFetch('x'));
    await expect(fetchPage('file:///etc/passwd')).rejects.toThrow('Only http(s)');
  });

  it('firecrawl mode is a placeholder for now', async () => {
    await expect(createFetchPage('firecrawl')('https://x.example')).rejects.toThrow('not implemented');
  });
});

describe('parsePaymentRequest', () => {
  it('ignores non-402, bad JSON, invalid address or amount', async () => {
    const payTo = await newAddress();
    expect(parsePaymentRequest(200, JSON.stringify({ payTo, amountLamports: '1' }))).toBeUndefined();
    expect(parsePaymentRequest(402, 'not json')).toBeUndefined();
    expect(parsePaymentRequest(402, JSON.stringify({ payTo: 'abc', amountLamports: '1' }))).toBeUndefined();
    expect(parsePaymentRequest(402, JSON.stringify({ payTo, amountLamports: 1 }))).toBeUndefined();
  });
});
