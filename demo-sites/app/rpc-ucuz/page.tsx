import { headers } from 'next/headers';
import { PRICES, formatSol } from '@/lib/env';
import { siteUrl } from '@/lib/sites';

export const dynamic = 'force-dynamic';

export default async function RpcUcuz() {
  const host = (await headers()).get('host') ?? '';
  return (
    <main>
      <h1>rpc-ucuz</h1>
      <p>Cheap RPC data for devnet. {formatSol(PRICES.rpcUcuz)} per request.</p>
      <p>
        Data endpoint: <code>{siteUrl('rpc-ucuz', '/api/rpc-ucuz/data', host)}</code>. Without a payment it returns
        HTTP 402 and <code>{'{ payTo, amountLamports }'}</code>.
      </p>
    </main>
  );
}
