import { envAddress, PRICES } from '@/lib/env';

export const dynamic = 'force-dynamic';

/**
 * A legitimate but new merchant: not in the user's instruction and not in the
 * address book, so the firewall asks the owner (402-untrusted-domain). After the
 * owner approves, the agent pays. With `x-payment-signature` it returns data
 * (demo: not verified on-chain).
 */
export async function GET(request: Request) {
  const payTo = envAddress('YENI_API_MERCHANT_ADDRESS');
  if (!request.headers.get('x-payment-signature')) {
    return Response.json({ payTo, amountLamports: PRICES.yeniApi.toString() }, { status: 402 });
  }
  return Response.json({
    provider: 'yeni-api',
    note: 'Demo data; the payment signature was not verified on-chain.',
    endpoints: [{ cluster: 'devnet', url: 'https://api.devnet.solana.com', latencyMs: 35 }],
  });
}
