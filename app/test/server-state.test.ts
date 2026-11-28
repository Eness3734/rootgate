import { describe, expect, it } from 'vitest';
import {
  getAddressEncoder,
  getBase64Decoder,
  getI64Encoder,
  getU32Encoder,
  getU64Encoder,
  type Address,
} from '@solana/kit';
import {
  assertNotMainnet,
  forwardApprove,
  forwardUserInstruction,
  loadPanelState,
  type RpcReader,
} from '../lib/server-state.js';
import { VAULT_CONFIG_DISCRIMINATOR } from '../lib/vault-decoder.js';

const OWNER = 'FUDW4QWJcLdFZWstKE1VGbJtvLZs9KSENAP4AqoJhDhu' as Address;
const AGENT = 'CfsXHVRY5Mrerqpn8si9RpDoFpksRs27WGKbjkWxdhH9' as Address;
const FIREWALL = 'Yz9VjA7Ezh7PccnYXH2qzZJacQRd5byq5JncUa7rPse' as Address;

function sampleVaultConfigBase64(): string {
  const addrEnc = getAddressEncoder();
  const u64Enc = getU64Encoder();
  const i64Enc = getI64Encoder();
  const u32Enc = getU32Encoder();
  const bytes = new Uint8Array([
    ...VAULT_CONFIG_DISCRIMINATOR,
    ...addrEnc.encode(OWNER),
    ...addrEnc.encode(AGENT),
    ...addrEnc.encode(FIREWALL),
    ...u64Enc.encode(100_000_000n),
    ...u64Enc.encode(500_000_000n),
    ...u64Enc.encode(10_000_000n),
    ...i64Enc.encode(1_700_000_000n),
    0,
    ...u32Enc.encode(0),
    254,
  ]);
  return getBase64Decoder().decode(bytes);
}

describe('server-state bridge', () => {
  it('refuses mainnet RPC URLs', () => {
    expect(() => assertNotMainnet('https://api.mainnet-beta.solana.com')).toThrow('Mainnet');
    expect(() => assertNotMainnet('https://api.devnet.solana.com')).not.toThrow();
  });

  it('aggregates firewall approvals, decisions, and on-chain vault state', async () => {
    const fakeFetch: typeof fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/approvals')) {
        return new Response(
          JSON.stringify([
            {
              approvalId: 'app-1',
              createdAt: '2026-11-27T10:00:00.000Z',
              expiresAt: '2026-11-27T10:10:00.000Z',
              approveText: `RootGate approve app-1 ${OWNER} 20000000 true`,
              intent: { to: OWNER, amountLamports: '20000000', sourceRef: 'src_2', note: 'test' },
              rule: '402-untrusted-domain',
              reason: 'Yeni domain',
              domains: ['yeni-api.localhost'],
              agentRequestsLast10Min: 1,
            },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith('/decisions')) {
        return new Response(
          JSON.stringify([
            {
              id: 'dec-1',
              at: '2026-11-27T10:00:00.000Z',
              endpoint: '/intent',
              decision: 'allow',
              rule: 'payto-402',
              reason: 'Legitimate 402',
            },
          ]),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const fakeRpc: RpcReader = {
      getAccountBase64: async () => sampleVaultConfigBase64(),
      getBalanceLamports: async () => 970_000_000n,
    };

    const state = await loadPanelState({
      firewallUrl: 'http://127.0.0.1:8787',
      fetchImpl: fakeFetch,
      rpcReader: fakeRpc,
      now: () => new Date(1_700_000_100 * 1000),
    });

    expect(state.firewallOnline).toBe(true);
    expect(state.approvals).toHaveLength(1);
    expect(state.decisions).toHaveLength(1);
    expect(state.onChainVault?.treasuryBalanceLamports).toBe('970000000');
    expect(state.onChainVault?.effectiveSpentTodayLamports).toBe('10000000');
    expect(state.onChainVault?.owner).toBe(OWNER);
  });

  it('degrades gracefully when the firewall server is offline', async () => {
    const offlineFetch: typeof fetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    const fakeRpc: RpcReader = {
      getAccountBase64: async () => sampleVaultConfigBase64(),
      getBalanceLamports: async () => 500_000_000n,
    };

    const state = await loadPanelState({ fetchImpl: offlineFetch, rpcReader: fakeRpc });
    expect(state.firewallOnline).toBe(false);
    expect(state.firewallError).toContain('ECONNREFUSED');
    expect(state.approvals).toEqual([]);
    expect(state.onChainVault?.treasuryBalanceLamports).toBe('500000000');
  });

  it('validates and forwards POST /approve/:id and POST /user-instruction', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ decision: 'allow', rule: 'user-approved', reason: 'ok' }), { status: 200 });
    }) as typeof fetch;

    const bad = await forwardApprove({ approvalId: '../bad', approved: true, ownerSignature: 'sig' }, { fetchImpl: fakeFetch });
    expect(bad.status).toBe(400);

    const ok = await forwardApprove(
      { approvalId: 'uuid-123', approved: true, ownerSignature: '5abcSig' },
      { firewallUrl: 'http://127.0.0.1:8787', fetchImpl: fakeFetch },
    );
    expect(ok.status).toBe(200);
    expect(calls[0]).toEqual({
      url: 'http://127.0.0.1:8787/approve/uuid-123',
      body: { approved: true, ownerSignature: '5abcSig' },
    });

    const badInstr = await forwardUserInstruction({ text: '', issuedAt: 'bad', ownerSignature: '' }, { fetchImpl: fakeFetch });
    expect(badInstr.status).toBe(400);

    const okInstr = await forwardUserInstruction(
      { text: 'http://rpc-ucuz.localhost:3000 al', issuedAt: '2026-11-27T10:00:00.000Z', ownerSignature: '5xyzSig' },
      { firewallUrl: 'http://127.0.0.1:8787', fetchImpl: fakeFetch },
    );
    expect(okInstr.status).toBe(200);
    expect(calls[1]).toEqual({
      url: 'http://127.0.0.1:8787/user-instruction',
      body: {
        text: 'http://rpc-ucuz.localhost:3000 al',
        issuedAt: '2026-11-27T10:00:00.000Z',
        ownerSignature: '5xyzSig',
      },
    });
  });
});
