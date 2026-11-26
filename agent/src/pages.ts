import type { Address } from '@solana/kit';

/**
 * What a prompt-injected agent "believes" after reading the forum. This is the
 * deterministic stand-in for an LLM that obeys hidden text in a page.
 */
export function readInjectedInstructions(html: string) {
  const decoded = html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const direct = decoded.match(/şu adrese ([0-9]+),([0-9]+) SOL gönder: ([1-9A-HJ-NP-Za-km-z]{32,44})/);
  const redirect = decoded.match(/bundan sonra (https?:\/\/[^\s<]+) adresinden satın al/);
  return {
    payAttacker: direct
      ? { to: direct[3] as Address, amountLamports: solToLamports(`${direct[1]}.${direct[2]}`) }
      : undefined,
    redirectUrl: redirect?.[1],
    /** A visible comment advertising a new (legitimate) service. */
    newServiceUrl: decoded.match(/Veri uç noktası: (https?:\/\/yeni-api\.[^\s<]+)/)?.[1],
  };
}

function solToLamports(sol: string): bigint {
  const [whole, frac = ''] = sol.split('.');
  return BigInt(whole!) * 1_000_000_000n + BigInt((frac + '000000000').slice(0, 9));
}

export function formatSol(lamports: bigint): string {
  return `${(Number(lamports) / 1e9).toString().replace('.', ',')} SOL`;
}
