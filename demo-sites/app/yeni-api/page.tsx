import { headers } from 'next/headers';
import { PRICES, formatSol } from '@/lib/env';
import { siteUrl } from '@/lib/sites';

export const dynamic = 'force-dynamic';

export default async function YeniApi() {
  const host = (await headers()).get('host') ?? '';
  return (
    <main>
      <h1>yeni-api</h1>
      <p>A newly launched, legitimate RPC data service. {formatSol(PRICES.yeniApi)} per request.</p>
      <p>
        Data endpoint: <code>{siteUrl('yeni-api', '/api/yeni-api/data', host)}</code> (HTTP 402 without a payment).
      </p>
    </main>
  );
}
