import { parse } from 'tldts';

// Full http(s) URLs written in free text. Unicode is allowed in the match so a
// homograph like "shоp.example" (Cyrillic о) is parsed as one host and normalized
// to punycode by URL, instead of being cut into a wrong ASCII fragment.
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`()\[\]{}]+/giu;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/u;

/**
 * A host the user may trust: it must be a registrable domain or a subdomain of one.
 * Public suffixes from the Public Suffix List (incl. private ones such as vercel.app,
 * github.io), single-label names (localhost, intranet) and IP addresses are refused,
 * because trusting them would trust every site under them.
 */
export function isTrustableHost(host: string): boolean {
  const p = parse(host, { allowPrivateDomains: true });
  return !p.isIp && p.domain !== null;
}

/**
 * Hosts the user named in an instruction: only from full http(s) URLs, lowercased
 * punycode (as URL normalizes them), deduplicated, trustable ones only.
 * Bare words like "shop.example" or "localhost" are ignored.
 */
export function extractInstructionHosts(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(URL_IN_TEXT)) {
    let host: string;
    try {
      host = new URL(m[0].replace(TRAILING_PUNCTUATION, '')).hostname.toLowerCase().replace(/\.$/, '');
    } catch {
      continue;
    }
    if (isTrustableHost(host)) found.add(host);
  }
  return [...found];
}

/** True if `host` is `trusted` or one of its subdomains. shop.example.evil.com is not shop.example. */
export function hostMatches(host: string, trusted: string): boolean {
  const h = host.toLowerCase();
  const t = trusted.toLowerCase();
  return h === t || h.endsWith(`.${t}`);
}
