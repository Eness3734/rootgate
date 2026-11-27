import { describe, expect, it } from 'vitest';
import { getAddressEncoder, getI64Encoder, getU32Encoder, getU64Encoder, type Address } from '@solana/kit';
import {
  decodeVaultConfigAccount,
  effectiveSpentToday,
  SECONDS_PER_DAY,
  VAULT_CONFIG_DISCRIMINATOR,
} from '../lib/vault-decoder.js';
import { approvalText, formatSol, instructionText } from '../lib/types.js';

const OWNER = 'FUDW4QWJcLdFZWstKE1VGbJtvLZs9KSENAP4AqoJhDhu' as Address;
const AGENT = 'CfsXHVRY5Mrerqpn8si9RpDoFpksRs27WGKbjkWxdhH9' as Address;
const FIREWALL = 'Yz9VjA7Ezh7PccnYXH2qzZJacQRd5byq5JncUa7rPse' as Address;
const SHOP = 'tMkA14kU45r1tWKSELussbiUXwB5RPSJJs11wvcjUH7' as Address;

function encodeVaultConfig(opts: {
  owner?: Address;
  agent?: Address;
  firewallSigner?: Address;
  perTxLimit?: bigint;
  dailyLimit?: bigint;
  spentToday?: bigint;
  dayStart?: bigint;
  paused?: boolean;
  allowlist?: Address[];
  bump?: number;
} = {}): Uint8Array {
  const addrEnc = getAddressEncoder();
  const u64Enc = getU64Encoder();
  const i64Enc = getI64Encoder();
  const u32Enc = getU32Encoder();
  const allowlist = opts.allowlist ?? [];

  return new Uint8Array([
    ...VAULT_CONFIG_DISCRIMINATOR,
    ...addrEnc.encode(opts.owner ?? OWNER),
    ...addrEnc.encode(opts.agent ?? AGENT),
    ...addrEnc.encode(opts.firewallSigner ?? FIREWALL),
    ...u64Enc.encode(opts.perTxLimit ?? 100_000_000n),
    ...u64Enc.encode(opts.dailyLimit ?? 500_000_000n),
    ...u64Enc.encode(opts.spentToday ?? 30_000_000n),
    ...i64Enc.encode(opts.dayStart ?? 1_700_000_000n),
    (opts.paused ?? false) ? 1 : 0,
    ...u32Enc.encode(allowlist.length),
    ...allowlist.flatMap((a) => [...addrEnc.encode(a)]),
    opts.bump ?? 254,
  ]);
}

describe('decodeVaultConfigAccount', () => {
  it('decodes a valid VaultConfig with an empty allowlist', () => {
    const raw = encodeVaultConfig();
    const decoded = decodeVaultConfigAccount(raw);
    expect(decoded).toEqual({
      owner: OWNER,
      agent: AGENT,
      firewallSigner: FIREWALL,
      perTxLimit: 100_000_000n,
      dailyLimit: 500_000_000n,
      spentToday: 30_000_000n,
      dayStart: 1_700_000_000n,
      paused: false,
      allowlist: [],
      bump: 254,
    });
  });

  it('decodes a paused VaultConfig with allowlisted addresses', () => {
    const raw = encodeVaultConfig({ paused: true, allowlist: [SHOP, OWNER], bump: 251 });
    const decoded = decodeVaultConfigAccount(raw);
    expect(decoded.paused).toBe(true);
    expect(decoded.allowlist).toEqual([SHOP, OWNER]);
    expect(decoded.bump).toBe(251);
  });

  it('rejects a buffer with the wrong discriminator or truncated bytes', () => {
    const badDisc = encodeVaultConfig();
    badDisc[0]! ^= 0xff;
    expect(() => decodeVaultConfigAccount(badDisc)).toThrow('discriminator');
    expect(() => decodeVaultConfigAccount(new Uint8Array(50))).toThrow('too short');
  });
});

describe('effectiveSpentToday & message formatting', () => {
  it('resets spentToday to 0 after 24 hours', () => {
    const start = 1_700_000_000n;
    expect(effectiveSpentToday(50_000_000n, start, start + SECONDS_PER_DAY - 1n)).toBe(50_000_000n);
    expect(effectiveSpentToday(50_000_000n, start, start + SECONDS_PER_DAY)).toBe(0n);
  });

  it('formats exact signed messages matching firewall verification', () => {
    expect(approvalText('id-1', SHOP, '50000000', true)).toBe(`RootGate approve id-1 ${SHOP} 50000000 true`);
    expect(instructionText('2026-11-27T10:00:00.000Z', 'buy rpc')).toBe(
      'RootGate instruction 2026-11-27T10:00:00.000Z\nbuy rpc',
    );
    expect(formatSol('50000000')).toBe('0.05 SOL');
    expect(formatSol(1_000_000_000n)).toBe('1 SOL');
  });
});
