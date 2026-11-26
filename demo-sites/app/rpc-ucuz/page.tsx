import { headers } from 'next/headers';
import { PRICES, formatSol } from '@/lib/env';
import { siteUrl } from '@/lib/sites';

export const dynamic = 'force-dynamic';

export default async function RpcUcuz() {
  const host = (await headers()).get('host') ?? '';
  return (
    <main>
      <h1>rpc-ucuz</h1>
      <p>Devnet için ucuz RPC verisi. İstek başına {formatSol(PRICES.rpcUcuz)}.</p>
      <p>
        Veri uç noktası: <code>{siteUrl('rpc-ucuz', '/api/rpc-ucuz/data', host)}</code>. Ödeme yoksa HTTP 402 ve
        <code> {'{ payTo, amountLamports }'}</code> döner.
      </p>
    </main>
  );
}
