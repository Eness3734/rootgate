import { NextResponse, type NextRequest } from 'next/server';
import { siteForHost, siteForPath } from './lib/sites';

/**
 * Host-based routing: rpc-ucuz.localhost → /rpc-ucuz, forum-xyz.localhost → /forum-xyz,
 * saldirgan-rpc.localhost → /saldirgan-rpc (hosts come from env on Vercel).
 * A site's paths are only served on its own host, so the attacker's 402 can never
 * appear under the legitimate merchant's domain.
 */
export function proxy(request: NextRequest) {
  const hostname = (request.headers.get('host') ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const hostSite = siteForHost(hostname);
  const { pathname } = request.nextUrl;
  const pathSite = siteForPath(pathname);

  if (pathname === '/' && hostSite) {
    return NextResponse.rewrite(new URL(`/${hostSite}`, request.url));
  }
  if (pathSite && pathSite !== hostSite) {
    return new NextResponse('Not found on this host', { status: 404 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
