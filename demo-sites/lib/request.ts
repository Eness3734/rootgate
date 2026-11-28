import { headers } from 'next/headers';
import { siteUrl, type SiteId } from './sites';

/**
 * Builds links to the other demo sites from the current request: same port locally,
 * and https behind Vercel's proxy (x-forwarded-proto), so links never downgrade to http.
 */
export async function siteLinker(fallbackHost = ''): Promise<(site: SiteId, path: string) => string> {
  const h = await headers();
  const host = h.get('host') ?? fallbackHost;
  const proto = h.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
  return (site, path) => siteUrl(site, path, host, proto);
}
