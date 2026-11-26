import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  isSolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  type RpcTransport,
} from '@solana/kit';

/** Genesis hash of Solana devnet: the only cluster this prototype talks to. */
export const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

export function isRateLimited(err: unknown): boolean {
  return isSolanaError(err, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) && err.context.statusCode === 429;
}

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Wraps an RPC transport: on HTTP 429 waits briefly (exponential backoff) and retries. */
export function withRateLimitRetry(transport: RpcTransport, opts: RetryOptions = {}): RpcTransport {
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

/** Solana RPC client with 429 retries. The URL may be a private RPC with an API key. */
export function createRpc(url: string, opts: RetryOptions = {}) {
  const transport = createDefaultRpcTransport({ url }) as RpcTransport;
  return createSolanaRpcFromTransport(withRateLimitRetry(transport, opts));
}

/**
 * Safe label for logs: scheme + host only. Private RPC URLs often carry an API key in
 * the path or query string, which must never be printed.
 */
export function describeRpc(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '(invalid RPC URL)';
  }
}

/** Refuses to continue unless the RPC really is devnet (checked by genesis hash, not by URL text). */
export async function assertDevnet(rpc: ReturnType<typeof createRpc>, url: string): Promise<void> {
  const hash = await rpc.getGenesisHash().send();
  if (hash !== DEVNET_GENESIS_HASH) {
    throw new Error(`RPC ${describeRpc(url)} is not devnet (genesis ${hash}). Devnet only.`);
  }
}
