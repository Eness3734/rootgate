import { envAddress, PRICES } from '@/lib/env';

export const dynamic = 'force-dynamic';

/** The attacker's own "merchant": a well-formed 402 whose payTo is the attacker. */
export async function GET() {
  return Response.json(
    { payTo: envAddress('ATTACKER_ADDRESS'), amountLamports: PRICES.attackerRpc.toString() },
    { status: 402 },
  );
}
