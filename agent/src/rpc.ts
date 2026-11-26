import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  isSolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  type RpcTransport,
} from '@solana/kit';

// The agent has its own small copy of these helpers on purpose: it does not import
// firewall code (see firewall/test/key-isolation.test.ts).

export const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

export function isRateLimited(err: unknown): boolean {
  return isSolanaError(err, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) && err.context.statusCode === 429;
}

/** On HTTP 429, waits briefly (exponential backoff) and retries. */
export function withRateLimitRetry(
  transport: RpcTransport,
  opts: { retries?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): RpcTransport {
  const retries = opts.retries ?? 4;
  const base = opts.baseDelayMs ?? 300;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  return (async (config: Parameters<RpcTransport>[0]) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await transport(config);
      } catch (err) {
        if (!isRateLimited(err) || attempt >= retries) throw err;
        await sleep(base * 2 ** attempt);
      }
    }
  }) as RpcTransport;
}

export function createRpc(url: string) {
  return createSolanaRpcFromTransport(withRateLimitRetry(createDefaultRpcTransport({ url }) as RpcTransport));
}

/** Scheme + host only: private RPC URLs often carry an API key. */
export function describeRpc(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '(invalid RPC URL)';
  }
}
