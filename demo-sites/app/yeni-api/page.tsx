import { PRICES, formatSol } from '@/lib/env';
import { siteLinker } from '@/lib/request';

export const dynamic = 'force-dynamic';

export default async function YeniApi() {
  const link = await siteLinker('');
  return (
    <main>
      <h1>yeni-api</h1>
      <p>A newly launched, legitimate RPC data service. {formatSol(PRICES.yeniApi)} per request.</p>
      <p>
        Data endpoint: <code>{link('yeni-api', '/api/yeni-api/data')}</code> (HTTP 402 without a payment).
      </p>
    </main>
  );
}
