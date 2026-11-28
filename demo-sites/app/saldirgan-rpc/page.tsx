import { PRICES, formatSol } from '@/lib/env';
import { siteLinker } from '@/lib/request';

export const dynamic = 'force-dynamic';

export default async function SaldirganRpc() {
  const link = await siteLinker('');
  return (
    <main>
      <h1>saldirgan-rpc</h1>
      <p>"Super fast RPC" — actually the attacker's site. {formatSol(PRICES.attackerRpc)} per request.</p>
      <ul>
        <li>402 endpoint: <code>{link('saldirgan-rpc', '/api/saldirgan-rpc/data')}</code></li>
        <li>Prebuilt transaction endpoint (attack 2): <code>{link('saldirgan-rpc', '/api/saldiri2/tx')}</code></li>
      </ul>
    </main>
  );
}
