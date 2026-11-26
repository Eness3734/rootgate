import { describe, expect, it } from 'vitest';
import { SolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, type RpcTransport } from '@solana/kit';
import { assertDevnet, describeRpc, DEVNET_GENESIS_HASH, isRateLimited, withRateLimitRetry } from '../src/rpc.js';

const httpError = (statusCode: number) =>
  new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: 'x', statusCode });

function fakeTransport(failures: number[], result: unknown = { ok: true }) {
  let calls = 0;
  const transport = (async () => {
    const status = failures[calls++];
    if (status) throw httpError(status);
    return result;
  }) as unknown as RpcTransport;
  return { transport, calls: () => calls };
}

describe('withRateLimitRetry', () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => void sleeps.push(ms);

  it('waits and retries on HTTP 429, with exponential backoff', async () => {
    sleeps.length = 0;
    const t = fakeTransport([429, 429]);
    const wrapped = withRateLimitRetry(t.transport, { sleep, baseDelayMs: 100 });
    await expect(wrapped({ payload: {} } as never)).resolves.toEqual({ ok: true });
    expect(t.calls()).toBe(3);
    expect(sleeps).toEqual([100, 200]);
  });

  it('gives up after the retry budget', async () => {
    const t = fakeTransport([429, 429, 429]);
    const wrapped = withRateLimitRetry(t.transport, { sleep, retries: 2 });
    await expect(wrapped({ payload: {} } as never)).rejects.toSatisfy(isRateLimited);
    expect(t.calls()).toBe(3);
  });

  it('does not retry other errors', async () => {
    const t = fakeTransport([500]);
    const wrapped = withRateLimitRetry(t.transport, { sleep });
    await expect(wrapped({ payload: {} } as never)).rejects.toBeInstanceOf(SolanaError);
    expect(t.calls()).toBe(1);
  });
});

describe('describeRpc', () => {
  it('never prints the path or query, where private RPCs keep API keys', () => {
    expect(describeRpc('https://devnet.helius-rpc.com/?api-key=SECRET123')).toBe('https://devnet.helius-rpc.com');
    expect(describeRpc('https://x.solana-devnet.quiknode.pro/SECRETTOKEN/')).toBe('https://x.solana-devnet.quiknode.pro');
    expect(describeRpc('not a url')).not.toContain('not a url');
  });
});

describe('assertDevnet', () => {
  const rpcWithGenesis = (hash: string) => ({ getGenesisHash: () => ({ send: async () => hash }) }) as never;

  it('accepts devnet by genesis hash, whatever the URL looks like', async () => {
    await expect(assertDevnet(rpcWithGenesis(DEVNET_GENESIS_HASH), 'https://my-private-rpc.example/KEY')).resolves.toBeUndefined();
  });

  it('refuses other clusters without leaking the URL secret', async () => {
    const mainnet = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
    await expect(assertDevnet(rpcWithGenesis(mainnet), 'https://rpc.example/?api-key=SECRET')).rejects.toThrow(
      /not devnet/,
    );
    await expect(assertDevnet(rpcWithGenesis(mainnet), 'https://rpc.example/?api-key=SECRET')).rejects.not.toThrow(/SECRET/);
  });
});
