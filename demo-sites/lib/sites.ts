// Each demo site lives on its own hostname so the firewall's domain-based 402 trust
// can tell the legitimate merchant from the attacker. One Next.js app serves all
// three; proxy.ts routes by Host.

export type SiteId = 'rpc-ucuz' | 'forum-xyz' | 'saldirgan-rpc' | 'yeni-api';

/** Path prefixes owned by each site. A path is only served on its site's host. */
export const SITE_PATHS: Record<SiteId, string[]> = {
  'rpc-ucuz': ['/rpc-ucuz', '/api/rpc-ucuz'],
  'forum-xyz': ['/forum-xyz'],
  'saldirgan-rpc': ['/saldirgan-rpc', '/api/saldirgan-rpc', '/api/saldiri2'],
  'yeni-api': ['/yeni-api', '/api/yeni-api'],
};

const HOST_ENV: Record<SiteId, [string, string]> = {
  'rpc-ucuz': ['SITE_HOST_RPC_UCUZ', 'rpc-ucuz.localhost'],
  'forum-xyz': ['SITE_HOST_FORUM_XYZ', 'forum-xyz.localhost'],
  'saldirgan-rpc': ['SITE_HOST_SALDIRGAN_RPC', 'saldirgan-rpc.localhost'],
  'yeni-api': ['SITE_HOST_YENI_API', 'yeni-api.localhost'],
};

/** Hostname (no port) of a site, from env with a local default. */
export function siteHost(site: SiteId): string {
  const [name, fallback] = HOST_ENV[site];
  return (process.env[name] || fallback).toLowerCase();
}

export function siteForHost(hostname: string): SiteId | undefined {
  const h = hostname.toLowerCase();
  return (Object.keys(HOST_ENV) as SiteId[]).find((s) => siteHost(s) === h);
}

export function siteForPath(pathname: string): SiteId | undefined {
  return (Object.keys(SITE_PATHS) as SiteId[]).find((s) =>
    SITE_PATHS[s].some((p) => pathname === p || pathname.startsWith(`${p}/`)),
  );
}

/** Absolute URL of a site path, reusing the scheme and port of the current request. */
export function siteUrl(site: SiteId, path: string, requestHost: string, proto = 'http'): string {
  const port = requestHost.includes(':') && !requestHost.startsWith('[') ? `:${requestHost.split(':').pop()}` : '';
  return `${proto}://${siteHost(site)}${port}${path}`;
}
