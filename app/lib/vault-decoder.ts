import { getAddressDecoder, getI64Decoder, getU32Decoder, getU64Decoder, type Address } from '@solana/kit';

/**
 * 8-byte Anchor account discriminator for `VaultConfig` from `shared/vault.json`.
 * Anchor prepends sha256("account:VaultConfig")[0..8] to the serialized struct.
 */
export const VAULT_CONFIG_DISCRIMINATOR = new Uint8Array([99, 86, 43, 216, 184, 102, 119, 77]);

export const MAX_ALLOWLIST = 10;
export const SECONDS_PER_DAY = 86_400n;

// Minimum byte length of VaultConfig with an empty allowlist:
// 8 (discriminator) + 32*3 (owner, agent, firewall_signer) + 8*4 (per_tx, daily, spent_today, day_start)
// + 1 (paused) + 4 (vec length) + 1 (bump) = 142 bytes.
const MIN_VAULT_CONFIG_LEN = 142;

export interface DecodedVaultConfig {
  owner: Address;
  agent: Address;
  firewallSigner: Address;
  perTxLimit: bigint;
  dailyLimit: bigint;
  spentToday: bigint;
  dayStart: bigint;
  paused: boolean;
  allowlist: Address[];
  bump: number;
}

/**
 * Decodes a raw `VaultConfig` account buffer using @solana/kit codecs.
 * Throws if the discriminator does not match or the buffer is malformed.
 */
export function decodeVaultConfigAccount(data: Uint8Array): DecodedVaultConfig {
  if (data.byteLength < MIN_VAULT_CONFIG_LEN) {
    throw new Error(`VaultConfig account too short (${data.byteLength} bytes, expected >= ${MIN_VAULT_CONFIG_LEN})`);
  }
  for (let i = 0; i < 8; i++) {
    if (data[i] !== VAULT_CONFIG_DISCRIMINATOR[i]) {
      throw new Error('Account discriminator does not match VaultConfig');
    }
  }

  const addrDec = getAddressDecoder();
  const u64Dec = getU64Decoder();
  const i64Dec = getI64Decoder();
  const u32Dec = getU32Decoder();

  const owner = addrDec.decode(data.subarray(8, 40));
  const agent = addrDec.decode(data.subarray(40, 72));
  const firewallSigner = addrDec.decode(data.subarray(72, 104));

  const perTxLimit = u64Dec.decode(data.subarray(104, 112));
  const dailyLimit = u64Dec.decode(data.subarray(112, 120));
  const spentToday = u64Dec.decode(data.subarray(120, 128));
  const dayStart = i64Dec.decode(data.subarray(128, 136));

  const pausedByte = data[136]!;
  if (pausedByte !== 0 && pausedByte !== 1) {
    throw new Error(`Invalid boolean byte for paused: ${pausedByte}`);
  }
  const paused = pausedByte === 1;

  const listLen = u32Dec.decode(data.subarray(137, 141));
  if (listLen > MAX_ALLOWLIST) {
    throw new Error(`Allowlist length ${listLen} exceeds MAX_ALLOWLIST (${MAX_ALLOWLIST})`);
  }

  const expectedLen = MIN_VAULT_CONFIG_LEN + listLen * 32;
  if (data.byteLength < expectedLen) {
    throw new Error(`VaultConfig truncated: need ${expectedLen} bytes for ${listLen} allowlist entries, got ${data.byteLength}`);
  }

  const allowlist: Address[] = [];
  let offset = 141;
  for (let i = 0; i < listLen; i++) {
    allowlist.push(addrDec.decode(data.subarray(offset, offset + 32)));
    offset += 32;
  }

  const bump = data[offset]!;

  return {
    owner,
    agent,
    firewallSigner,
    perTxLimit,
    dailyLimit,
    spentToday,
    dayStart,
    paused,
    allowlist,
    bump,
  };
}

/**
 * Computes effective daily spend at `nowUnixSeconds`, mirroring the on-chain
 * 24-hour window reset check (`now - day_start >= 86_400`).
 */
export function effectiveSpentToday(spentToday: bigint, dayStart: bigint, nowUnixSeconds: bigint): bigint {
  if (nowUnixSeconds - dayStart >= SECONDS_PER_DAY) {
    return 0n;
  }
  return spentToday;
}
