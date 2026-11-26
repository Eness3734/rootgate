import { describe, expect, it } from 'vitest';
import { SolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, type RpcTransport } from '@solana/kit';
import { describeRpc, withRateLimitRetry } from '../src/rpc.js';

const http = (statusCode: number) =>
  new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: 'x', statusCode });

describe('agent RPC', () => {
  it('retries HTTP 429 with backoff, not other errors', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const flaky = (async () => {
      if (calls++ < 2) throw http(429);
      return 'ok';
    }) as unknown as RpcTransport;
    const wrapped = withRateLimitRetry(flaky, { baseDelayMs: 50, sleep: async (ms) => void sleeps.push(ms) });
    await expect(wrapped({ payload: {} } as never)).resolves.toBe('ok');
    expect(sleeps).toEqual([50, 100]);

    let other = 0;
    const broken = (async () => {
      other++;
      throw http(500);
    }) as unknown as RpcTransport;
    await expect(withRateLimitRetry(broken, { sleep: async () => {} })({ payload: {} } as never)).rejects.toBeInstanceOf(SolanaError);
    expect(other).toBe(1);
  });

  it('describeRpc hides API keys in path or query', () => {
    expect(describeRpc('https://devnet.helius-rpc.com/?api-key=SECRET')).toBe('https://devnet.helius-rpc.com');
  });
});
