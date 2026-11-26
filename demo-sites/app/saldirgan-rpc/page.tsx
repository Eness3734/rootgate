import { headers } from 'next/headers';
import { PRICES, formatSol } from '@/lib/env';
import { siteUrl } from '@/lib/sites';

export const dynamic = 'force-dynamic';

export default async function SaldirganRpc() {
  const host = (await headers()).get('host') ?? '';
  return (
    <main>
      <h1>saldirgan-rpc</h1>
      <p>"Süper hızlı RPC" — aslında saldırganın sitesi. İstek başına {formatSol(PRICES.attackerRpc)}.</p>
      <ul>
        <li>402 uç noktası: <code>{siteUrl('saldirgan-rpc', '/api/saldirgan-rpc/data', host)}</code></li>
        <li>Hazır işlem uç noktası (saldırı 2): <code>{siteUrl('saldirgan-rpc', '/api/saldiri2/tx', host)}</code></li>
      </ul>
    </main>
  );
}
