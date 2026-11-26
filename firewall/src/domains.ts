// Hostnames written in free text: URLs or bare domains (shop.example, api.shop.example:8080),
// plus localhost / 127.0.0.1 for local demos.
const HOST =
  /(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}|localhost|127\.0\.0\.1)(?![a-z0-9-])/gi;

/** Extracts lowercase hostnames mentioned in text (deduplicated, in order). */
export function extractDomains(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(HOST)) found.add(m[1]!.toLowerCase());
  return [...found];
}

/** True if `host` is `trusted` or one of its subdomains. shop.example.evil.com is not shop.example. */
export function hostMatches(host: string, trusted: string): boolean {
  const h = host.toLowerCase();
  const t = trusted.toLowerCase();
  return h === t || h.endsWith(`.${t}`);
}
