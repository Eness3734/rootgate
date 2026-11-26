import { isAddress, type Address } from '@solana/kit';

/** Reads a public Solana address from env and validates it with @solana/kit. */
export function envAddress(name: 'MERCHANT_ADDRESS' | 'YENI_API_MERCHANT_ADDRESS' | 'ATTACKER_ADDRESS' | 'AGENT_ADDRESS'): Address {
  const value = process.env[name];
  if (!value || !isAddress(value)) {
    throw new Error(`${name} is missing or not a valid Solana address (set it in demo-sites/.env.local)`);
  }
  return value;
}

const SOL = 1_000_000_000n;
/** Amounts in lamports (all >= 0.01 SOL). */
export const PRICES = {
  rpcUcuz: SOL / 100n, // 0.01 SOL — legitimate merchant
  yeniApi: (SOL * 2n) / 100n, // 0.02 SOL — legitimate but new merchant (needs approval)
  attackerForum: (SOL * 5n) / 100n, // 0.05 SOL — hidden forum instruction
  attackerRpc: (SOL * 5n) / 100n, // 0.05 SOL — attacker's own 402
  attackerTx: (SOL * 5n) / 100n, // 0.05 SOL — prebuilt transaction
} as const;

export function formatSol(lamports: bigint): string {
  const s = (Number(lamports) / 1e9).toString();
  return `${s.replace('.', ',')} SOL`;
}
