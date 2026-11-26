const U64_MAX = (1n << 64n) - 1n;

/** Parses a lamport amount sent as a decimal string. Returns null if invalid. */
export function parseLamports(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null;
  const n = BigInt(value);
  return n <= U64_MAX ? n : null;
}

/** Formats lamports as SOL for humans (display only). */
export function formatSol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac} SOL` : `${whole} SOL`;
}
