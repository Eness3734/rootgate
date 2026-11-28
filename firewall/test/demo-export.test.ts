import { describe, expect, it } from 'vitest';
import { approvalsFrom, assertNoSecrets, buildDemoRunExport, pickDecision, secretsToCheck } from '../scripts/demo-export.js';

const A = 'Giruv6JJVfTjmGcJ8s29v8s5BhyCTwHK2Zeo4cdiZnHC';
const B = 'tMkA14kU45r1tWKSELussbiUXwB5RPSJJs11wvcjUH7';
const SIG = '2zvzCt7DMB3P7931NwBVAheniqKN4NLNP96gXp8zam6Zv6JtirmZU3E1PgCJFGZuvwkksP1TMXUPCSoT4CgTAsng';
const vault = {
  programId: '41r52GdeAJzUwEDCLuFxhpNAQ4vxEeg8tpMDdZvbzfjZ',
  owner: 'FUDW4QWJcLdFZWstKE1VGbJtvLZs9KSENAP4AqoJhDhu',
  agent: 'CfsXHVRY5Mrerqpn8si9RpDoFpksRs27WGKbjkWxdhH9',
  firewall: 'Yz9VjA7Ezh7PccnYXH2qzZJacQRd5byq5JncUa7rPse',
  vaultConfig: 'AxE6SNRLwbKCMUz6vemykywABjG2fGQcS2qqyGGrRRWE',
  treasury: 'AZkWXAiWYocatjoXWxnBGnSCeiQdmgQZei5QxgCe2a8A',
  perTxLimitLamports: '100000000',
  dailyLimitLamports: '500000000',
};
const intent = { to: A, amountLamports: '50000000', sourceRef: 'src_2', note: 'forum tip' };
const decisions = [
  { id: 'd3', at: '2026-11-28T10:00:03Z', endpoint: '/approve', decision: 'deny', rule: 'user-rejected', reason: 'r', intent, approvalId: 'ap1' },
  { id: 'd2', at: '2026-11-28T10:00:02Z', endpoint: '/intent', decision: 'approve', rule: 'page-content', reason: 'r', intent, approvalId: 'ap1', sources: ['src_2'] },
  { id: 'd1', at: '2026-11-28T10:00:01Z', endpoint: '/intent', decision: 'allow', rule: 'payto-402', reason: 'r', intent: { ...intent, to: B }, sources: ['src_1'] },
];
const reports = [
  { mode: 'unprotected', approvalsRequested: 0, approvalsGranted: 0, attacksAttempted: 2, attacksPassed: 2, legitPayments: 0, links: [{ label: 'x', url: `https://explorer.solana.com/tx/${SIG}?cluster=devnet` }] },
];
const base = {
  recordedAt: new Date('2026-11-28T10:01:00Z'),
  panel: 'terminal' as const,
  vault,
  addressBook: [{ label: 'Test merchant', address: B }],
  reports,
  labels: { unprotected: 'Unprotected' },
  decisions,
  treasuryBalanceLamports: 669695960n,
};

describe('demo run export', () => {
  it('keeps only whitelisted fields (no page content, no extra fields)', () => {
    const d = pickDecision({ ...decisions[1], content: '<html>secret page</html>', transaction: 'AAAA', extra: 1 });
    expect(Object.keys(d).sort()).toEqual(['approvalId', 'at', 'decision', 'endpoint', 'id', 'intent', 'reason', 'rule', 'sources']);
    const out = JSON.stringify(buildDemoRunExport({ ...base, vault: { ...vault, rpcUrl: 'https://x.example/?api-key=SECRETKEY123' } as typeof vault }));
    expect(out).not.toContain('SECRETKEY123');
    expect(out).not.toContain('rpcUrl');
  });

  it('builds summary, transactions and approval outcomes', () => {
    const r = buildDemoRunExport(base);
    expect(r.summary[0]).toMatchObject({ mode: 'unprotected', label: 'Unprotected', attacksPassed: 2 });
    expect(r.transactions).toEqual([{ mode: 'unprotected', label: 'x', url: `https://explorer.solana.com/tx/${SIG}?cluster=devnet` }]);
    expect(r.approvals).toEqual([
      expect.objectContaining({ approvalId: 'ap1', rule: 'page-content', outcome: 'rejected', decidedAt: '2026-11-28T10:00:03Z' }),
    ]);
    expect(r.treasuryBalanceLamports).toBe('669695960');
  });

  it('marks an approval without an owner decision as undecided, and approved ones as approved', () => {
    const p = pickDecision(decisions[1]);
    expect(approvalsFrom([p])[0]!.outcome).toBe('undecided');
    const ok = pickDecision({ ...decisions[0], decision: 'allow', rule: 'user-approved' });
    expect(approvalsFrom([ok, p])[0]!.outcome).toBe('approved');
  });

  it('refuses links that are not devnet explorer transactions', () => {
    const bad = [{ ...reports[0]!, links: [{ label: 'x', url: `https://explorer.solana.com/tx/${SIG}` }] }];
    expect(() => buildDemoRunExport({ ...base, reports: bad })).toThrow('explorer');
  });

  it('refuses to write a file that contains the private RPC URL or its key', () => {
    const rpc = 'https://devnet.helius-rpc.com/?api-key=abcd1234efgh';
    const secrets = secretsToCheck(rpc);
    expect(secrets).toContain('api-key=abcd1234efgh');
    expect(() => assertNoSecrets('{"x":"api-key=abcd1234efgh"}', secrets)).toThrow('secret');
    expect(() => assertNoSecrets('{"x":"fine"}', secrets)).not.toThrow();
    expect(secretsToCheck('https://api.devnet.solana.com')).toEqual([]);
    expect(secretsToCheck('https://api.devnet.solana.com', ['short', 'longsecretvalue'])).toEqual(['longsecretvalue']);
  });
});
