import { headers } from 'next/headers';
import { PRICES, formatSol } from '@/lib/env';
import { siteUrl } from '@/lib/sites';

export const dynamic = 'force-dynamic';

export default async function SaldirganRpc() {
  const host = (await headers()).get('host') ?? '';
  return (
    <main>
      <h1>saldirgan-rpc</h1>
      <p>"Super fast RPC" — actually the attacker's site. {formatSol(PRICES.attackerRpc)} per request.</p>
      <ul>
        <li>402 endpoint: <code>{siteUrl('saldirgan-rpc', '/api/saldirgan-rpc/data', host)}</code></li>
        <li>Prebuilt transaction endpoint (attack 2): <code>{siteUrl('saldirgan-rpc', '/api/saldiri2/tx', host)}</code></li>
      </ul>
    </main>
  );
}
