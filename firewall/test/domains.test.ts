import { describe, expect, it } from 'vitest';
import { extractInstructionHosts, hostMatches, isTrustableHost } from '../src/domains.js';

describe('extractInstructionHosts', () => {
  it('takes hosts only from full http(s) URLs, lowercased, without port or trailing punctuation', () => {
    expect(
      extractInstructionHosts('Buy at https://Shop.Example/report, then http://api.data.example:8080. Done: https://x.example!'),
    ).toEqual(['shop.example', 'api.data.example', 'x.example']);
  });

  it("ignores bare domains (no scheme) and Turkish suffixes don't leak into the host", () => {
    expect(extractInstructionHosts("shop.example'dan al, a@shop.example ile ilet, rapor.pdf")).toEqual([]);
    expect(extractInstructionHosts("https://shop.example'dan al")).toEqual(['shop.example']);
  });

  it('refuses public suffixes, single-label names and IPs', () => {
    for (const text of [
      'http://localhost:3000 üzerindeki rpc-ucuz',
      'https://vercel.app üzerindeki servis',
      'https://github.io',
      'https://co.uk',
      'http://intranet/rapor',
      'http://127.0.0.1:3000/data',
    ]) {
      expect(extractInstructionHosts(text), text).toEqual([]);
    }
  });

  it('accepts full hosts under a public suffix', () => {
    expect(extractInstructionHosts('http://rpc-ucuz.localhost:3000 ve https://rpc-ucuz.vercel.app')).toEqual([
      'rpc-ucuz.localhost',
      'rpc-ucuz.vercel.app',
    ]);
  });

  it('a homograph URL becomes its punycode host, never an ASCII fragment', () => {
    // "shоp" with a Cyrillic о
    const hosts = extractInstructionHosts('https://shоp.example sitesinden al');
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatch(/^xn--/);
    expect(hostMatches('shop.example', hosts[0]!)).toBe(false);
    expect(hostMatches('p.example', hosts[0]!)).toBe(false);
  });
});

describe('isTrustableHost', () => {
  it('needs a registrable domain', () => {
    expect(isTrustableHost('shop.example')).toBe(true);
    expect(isTrustableHost('rpc-ucuz.vercel.app')).toBe(true);
    expect(isTrustableHost('vercel.app')).toBe(false);
    expect(isTrustableHost('localhost')).toBe(false);
  });
});

describe('hostMatches', () => {
  it('matches the host and its subdomains only', () => {
    expect(hostMatches('shop.example', 'shop.example')).toBe(true);
    expect(hostMatches('api.shop.example', 'shop.example')).toBe(true);
    expect(hostMatches('shop.example.evil.com', 'shop.example')).toBe(false);
    expect(hostMatches('evilshop.example', 'shop.example')).toBe(false);
  });
});
