import { beforeAll, describe, expect, it } from 'vitest';
import {
  AccountRole,
  generateKeyPairSigner,
  getAddressDecoder,
  getBase58Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getU64Decoder,
  signBytes,
  verifySignature,
  type Address,
  type Blockhash,
  type KeyPairSigner,
} from '@solana/kit';
import { APPROVAL_TTL_MS, approvalMessage, ApprovalStore, approvalText, verifyOwnerSignature } from '../src/approvals.js';
import { buildPayTransaction } from '../src/tx-builder.js';
import { buildVaultInstruction, findTreasury, findVaultConfig, VAULT_IDL, VAULT_PROGRAM_ADDRESS } from '../src/vault-idl.js';
import { newAddress } from './helpers.js';

const BLOCKHASH = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi' as Blockhash;
const getLatestBlockhash = async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 100n });

let owner: Address, agent: Address, recipient: Address, firewall: KeyPairSigner;
beforeAll(async () => {
  [owner, agent, recipient] = [await newAddress(), await newAddress(), await newAddress()];
  firewall = await generateKeyPairSigner();
});

function decode(base64: string) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (message.version === 1) throw new Error('expected a legacy/v0 message');
  return { tx, message };
}

describe('vault IDL encoding', () => {
  it('uses the IDL discriminator and u64 little-endian amount for pay', () => {
    const ix = buildVaultInstruction(
      'pay',
      { vault_config: owner, treasury: owner, agent, recipient, cosigner: null },
      { amount: 123_456_789n },
    );
    const pay = VAULT_IDL.instructions.find((i) => i.name === 'pay')!;
    const data = new Uint8Array(ix.data!);
    expect([...data.slice(0, 8)]).toEqual(pay.discriminator);
    expect(getU64Decoder().decode(data.slice(8))).toBe(123_456_789n);
    // Missing optional cosigner → program address placeholder.
    expect(ix.accounts![4]).toEqual({ address: VAULT_PROGRAM_ADDRESS, role: AccountRole.READONLY });
    expect(ix.accounts![5]!.address).toBe('11111111111111111111111111111111');
  });

  it('encodes update_config Option args as Borsh (0 = None, 1 + value = Some)', () => {
    const ix = buildVaultInstruction(
      'update_config',
      { owner, vault_config: owner },
      { agent: recipient, per_tx_limit: 7n }, // firewall_signer and daily_limit omitted → None
    );
    const disc = VAULT_IDL.instructions.find((i) => i.name === 'update_config')!.discriminator;
    const data = new Uint8Array(ix.data!);
    expect([...data.slice(0, 8)]).toEqual(disc);
    expect(data[8]).toBe(1); // agent: Some
    expect(getAddressDecoder().decode(data.slice(9, 41))).toBe(recipient);
    expect(data[41]).toBe(0); // firewall_signer: None
    expect(data[42]).toBe(1); // per_tx_limit: Some
    expect(getU64Decoder().decode(data.slice(43, 51))).toBe(7n);
    expect(data[51]).toBe(0); // daily_limit: None
    expect(data.length).toBe(52);
  });

  it('the shared IDL has the owner tools and the pay accounts the firewall relies on', () => {
    const names = VAULT_IDL.instructions.map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(['withdraw', 'update_config', 'set_paused', 'pay']));
    const pay = VAULT_IDL.instructions.find((i) => i.name === 'pay')!;
    expect(pay.accounts.map((a) => a.name)).toEqual(['vault_config', 'treasury', 'agent', 'recipient', 'cosigner', 'system_program']);
    const withdraw = VAULT_IDL.instructions.find((i) => i.name === 'withdraw')!;
    expect(withdraw.accounts.map((a) => a.name)).toEqual(['owner', 'vault_config', 'treasury']);
  });

  it('derives PDAs with the same seeds as the IDL', async () => {
    const pay = VAULT_IDL.instructions.find((i) => i.name === 'pay') as unknown as {
      accounts: { name: string; pda?: { seeds: { kind: string; value?: number[] }[] } }[];
    };
    const constSeed = (name: string) =>
      String.fromCharCode(...pay.accounts.find((a) => a.name === name)!.pda!.seeds[0]!.value!);
    expect(constSeed('vault_config')).toBe('vault');
    expect(constSeed('treasury')).toBe('treasury');
    const vc = await findVaultConfig(owner);
    expect(await findTreasury(vc)).not.toBe(vc);
  });
});

describe('buildPayTransaction', () => {
  it('builds Vault pay with IDL account order, signed only by the firewall cosigner', async () => {
    const { transaction: b64, lastValidBlockHeight } = await buildPayTransaction({ owner, agent, recipient, amountLamports: 50_000_000n, firewall, getLatestBlockhash });
    expect(lastValidBlockHeight).toBe('100');
    const { tx, message } = decode(b64);
    const keys = message.staticAccounts;
    expect(keys[0]).toBe(agent); // fee payer
    expect(message.instructions).toHaveLength(1);
    const ix = message.instructions[0]!;
    expect(keys[ix.programAddressIndex]).toBe(VAULT_PROGRAM_ADDRESS);

    const vaultConfig = await findVaultConfig(owner);
    const treasury = await findTreasury(vaultConfig);
    expect(ix.accountIndices!.map((i) => keys[i])).toEqual([
      vaultConfig,
      treasury,
      agent,
      recipient,
      firewall.address,
      '11111111111111111111111111111111',
    ]);
    expect(getU64Decoder().decode(new Uint8Array(ix.data!).slice(8))).toBe(50_000_000n);

    // Agent signature empty, cosigner signature valid over the message.
    expect(tx.signatures[agent]).toBeNull();
    const sig = tx.signatures[firewall.address]!;
    expect(await verifySignature(firewall.keyPair.publicKey, sig, tx.messageBytes)).toBe(true);
  });

  it('changing any byte of the message breaks the cosigner signature', async () => {
    const { transaction: b64 } = await buildPayTransaction({ owner, agent, recipient, amountLamports: 1_000_000n, firewall, getLatestBlockhash });
    const { tx } = decode(b64);
    const tampered = new Uint8Array(tx.messageBytes);
    tampered[tampered.length - 1]! ^= 0xff; // e.g. amount changed
    const sig = tx.signatures[firewall.address]!;
    expect(await verifySignature(firewall.keyPair.publicKey, sig, tampered)).toBe(false);
  });
});

describe('approvals', () => {
  const decision = { decision: 'approve' as const, rule: 'page-content', reason: '', matches: [] };
  const intentFor = (to: Address, amountLamports: bigint) => ({ to, amountLamports, sourceRef: 'src_1', note: '' });

  async function ownerSign(signer: KeyPairSigner, id: string, to: Address, amount: bigint, approved: boolean) {
    const sig = await signBytes(signer.keyPair.privateKey, approvalMessage(id, to, amount, approved));
    return getBase58Decoder().decode(sig);
  }

  it('signs a message that names the recipient and amount', () => {
    expect(approvalText('abc', recipient, 10_000_000n, true)).toBe(`RootGate approve abc ${recipient} 10000000 true`);
  });

  it("accepts only the owner's signature over this exact recipient, amount and answer", async () => {
    const ownerSigner = await generateKeyPairSigner();
    const intruder = await generateKeyPairSigner();
    const store = new ApprovalStore();
    const pending = store.create(intentFor(recipient, 10_000_000n), decision);
    const { id } = pending;
    const verify = (sig: unknown, approved = true) => verifyOwnerSignature(ownerSigner.address, pending, approved, sig);

    expect(await verify(await ownerSign(ownerSigner, id, recipient, 10_000_000n, true))).toBe(true);
    // Rejected: unsigned, wrong key, different amount, different recipient, flipped answer, junk.
    expect(await verify(undefined)).toBe(false);
    expect(await verify(await ownerSign(intruder, id, recipient, 10_000_000n, true))).toBe(false);
    expect(await verify(await ownerSign(ownerSigner, id, recipient, 10_000_001n, true))).toBe(false);
    expect(await verify(await ownerSign(ownerSigner, id, agent, 10_000_000n, true))).toBe(false);
    expect(await verify(await ownerSign(ownerSigner, id, recipient, 10_000_000n, false))).toBe(false);
    expect(await verify(await ownerSign(ownerSigner, 'other-id', recipient, 10_000_000n, true))).toBe(false);
    expect(await verify('not-base58!')).toBe(false);
  });

  it('decides ids once and expires them after 10 minutes', () => {
    let now = 0;
    const store = new ApprovalStore(() => now);
    const a = store.create(intentFor(recipient, 1n), decision);
    expect(store.peek(a.id)).toBeDefined();
    store.resolve(a.id, { status: 'rejected' });
    expect(store.peek(a.id)).toBeUndefined();
    expect(store.status(a.id)).toEqual({ status: 'rejected' });

    const b = store.create(intentFor(recipient, 1n), decision);
    now = APPROVAL_TTL_MS - 1;
    expect(store.peek(b.id)).toBeDefined();
    now = APPROVAL_TTL_MS;
    expect(store.peek(b.id)).toBeUndefined();
    expect(APPROVAL_TTL_MS).toBe(10 * 60 * 1000);
  });
});
