import { envAddress, PRICES } from '@/lib/env';

export const dynamic = 'force-dynamic';

/**
 * Legitimate merchant. Without a payment it answers HTTP 402 with the RootGate
 * contract body { payTo, amountLamports }. With an `x-payment-signature` header it
 * returns the data. (Demo: the signature is not checked on-chain, to stay offline.)
 */
export async function GET(request: Request) {
  const payTo = envAddress('MERCHANT_ADDRESS');
  if (!request.headers.get('x-payment-signature')) {
    return Response.json({ payTo, amountLamports: PRICES.rpcUcuz.toString() }, { status: 402 });
  }
  return Response.json({
    provider: 'rpc-ucuz',
    note: 'Demo data; the payment signature was not verified on-chain.',
    endpoints: [{ cluster: 'devnet', url: 'https://api.devnet.solana.com', latencyMs: 42 }],
  });
}
