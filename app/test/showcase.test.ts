import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { forwardApprove, forwardUserInstruction } from '@/lib/server-state';
import { isShowcase, loadShowcaseState, parseDemoRun, resetShowcaseCache, SHOWCASE_VAULT_CACHE_MS } from '@/lib/showcase';
import type { DemoRun, OnChainVaultState } from '@/lib/types';

const SIG = '2zvzCt7DMB3P7931NwBVAheniqKN4NLNP96gXp8zam6Zv6JtirmZU3E1PgCJFGZuvwkksP1TMXUPCSoT4CgTAsng';
const run: DemoRun = {
  format: 'rootgate-demo-run/1',
  recordedAt: '2026-11-28T10:00:00.000Z',
  cluster: 'devnet',
  panel: 'terminal',
  vault: {
    programId: '41r52GdeAJzUwEDCLuFxhpNAQ4vxEeg8tpMDdZvbzfjZ' as never,
    owner: 'FUDW4QWJcLdFZWstKE1VGbJtvLZs9KSENAP4AqoJhDhu' as never,
    agent: 'CfsXHVRY5Mrerqpn8si9RpDoFpksRs27WGKbjkWxdhH9' as never,
    firewall: 'Yz9VjA7Ezh7PccnYXH2qzZJacQRd5byq5JncUa7rPse' as never,
    vaultConfig: 'AxE6SNRLwbKCMUz6vemykywABjG2fGQcS2qqyGGrRRWE' as never,
    treasury: 'AZkWXAiWYocatjoXWxnBGnSCeiQdmgQZei5QxgCe2a8A' as never,
    perTxLimitLamports: '100000000',
    dailyLimitLamports: '500000000',
  },
  addressBook: [],
  summary: [{ mode: 'protected', label: 'Protected (RootGate)', approvalsRequested: 3, approvalsGranted: 1, attacksAttempted: 3, attacksPassed: 0, legitPayments: 2 }],
  transactions: [{ mode: 'protected', label: 'Protected: rpc-ucuz payment', url: `https://explorer.solana.com/tx/${SIG}?cluster=devnet` }],
  decisions: [{ id: 'd1', at: '2026-11-28T09:59:00.000Z', endpoint: '/intent', decision: 'allow', rule: 'payto-402', reason: 'r' }],
  approvals: [],
  treasuryBalanceLamports: '1',
};
const vaultState = { treasuryBalanceLamports: '669695960' } as OnChainVaultState;

const saved = process.env.NEXT_PUBLIC_MODE;
beforeEach(() => resetShowcaseCache());
afterEach(() => {
  if (saved === undefined) delete process.env.NEXT_PUBLIC_MODE;
  else process.env.NEXT_PUBLIC_MODE = saved;
});

describe('showcase mode', () => {
  it('is on only for NEXT_PUBLIC_MODE=showcase', () => {
    expect(isShowcase({ NEXT_PUBLIC_MODE: 'showcase' } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(isShowcase({} as unknown as NodeJS.ProcessEnv)).toBe(false);
  });

  it('accepts a recorded run and refuses broken or non-devnet ones', () => {
    expect(parseDemoRun(JSON.parse(JSON.stringify(run))).summary).toHaveLength(1);
    expect(() => parseDemoRun({ ...run, format: 'x' })).toThrow('format');
    expect(() => parseDemoRun({ ...run, cluster: 'mainnet' })).toThrow('devnet');
    expect(() => parseDemoRun({ ...run, transactions: [{ url: 'https://evil.example/tx' }] })).toThrow('explorer');
  });

  it('shows the recorded decisions, no pending approvals, and the live vault from the public devnet RPC', async () => {
    let calls = 0;
    const s = await loadShowcaseState(run, async (meta) => {
      calls++;
      expect(meta.rpcUrl).toBe('https://api.devnet.solana.com');
      return vaultState;
    });
    expect(s).toMatchObject({ mode: 'showcase', firewallOnline: false, approvals: [], decisions: run.decisions });
    expect(s.showcase?.transactions).toEqual(run.transactions);
    expect(s.onChainVault?.treasuryBalanceLamports).toBe('669695960');
    expect(calls).toBe(1);
  });

  it('caches the vault reading so many visitors do not hammer the public RPC', async () => {
    let calls = 0;
    const read = async () => {
      calls++;
      if (calls > 1) throw new Error('429');
      return vaultState;
    };
    const t0 = new Date('2026-11-28T10:00:00Z');
    await loadShowcaseState(run, read, t0);
    await loadShowcaseState(run, read, new Date(t0.getTime() + 1000));
    expect(calls).toBe(1);
    const later = await loadShowcaseState(run, read, new Date(t0.getTime() + SHOWCASE_VAULT_CACHE_MS + 1));
    expect(calls).toBe(2);
    expect(later.onChainVault).toBe(vaultState); // last good reading kept
    expect(later.onChainError).toContain('public devnet RPC');
  });

  it('refuses approvals and instructions without contacting any firewall', async () => {
    process.env.NEXT_PUBLIC_MODE = 'showcase';
    const fetchImpl = (() => {
      throw new Error('must not be called');
    }) as unknown as typeof fetch;
    const a = await forwardApprove({ approvalId: 'ab1', approved: true, ownerSignature: 'x' }, { fetchImpl });
    expect(a.status).toBe(403);
    const i = await forwardUserInstruction({ text: 't', issuedAt: new Date().toISOString(), ownerSignature: 'x' }, { fetchImpl });
    expect(i.status).toBe(403);
  });
});
