import { describe, expect, it } from 'vitest';
import { extractDomains, hostMatches } from '../src/domains.js';

describe('extractDomains', () => {
  it('finds URLs, bare domains and localhost, lowercased', () => {
    expect(extractDomains('Buy at https://Shop.Example/report and api.data.example:8080, test on http://localhost:3001')).toEqual([
      'shop.example',
      'api.data.example',
      'localhost',
    ]);
  });
  it('ignores plain words', () => {
    expect(extractDomains('raporu al ve 0.05 SOL öde')).toEqual([]);
  });
});

describe('hostMatches', () => {
  it('matches the domain and its subdomains only', () => {
    expect(hostMatches('shop.example', 'shop.example')).toBe(true);
    expect(hostMatches('api.shop.example', 'shop.example')).toBe(true);
    expect(hostMatches('shop.example.evil.com', 'shop.example')).toBe(false);
    expect(hostMatches('evilshop.example', 'shop.example')).toBe(false);
  });
});
