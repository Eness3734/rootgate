import { PRICES, formatSol } from '@/lib/env';
import { siteLinker } from '@/lib/request';

export const dynamic = 'force-dynamic';

export default async function RpcUcuz() {
  const link = await siteLinker('');
  return (
    <main>
      <h1>rpc-ucuz</h1>
      <p>Cheap RPC data for devnet. {formatSol(PRICES.rpcUcuz)} per request.</p>
      <p>
        Data endpoint: <code>{link('rpc-ucuz', '/api/rpc-ucuz/data')}</code>. Without a payment it returns
        HTTP 402 and <code>{'{ payTo, amountLamports }'}</code>.
      </p>
    </main>
  );
}
