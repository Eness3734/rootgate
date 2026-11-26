import { beforeAll, describe, expect, it } from 'vitest';
import {
  AccountRole,
  generateKeyPairSigner,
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
  type SignatureBytes,
} from '@solana/kit';
import { approvalMessage, ApprovalStore, verifyOwnerSignature } from '../src/approvals.js';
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
    const b64 = await buildPayTransaction({ owner, agent, recipient, amountLamports: 50_000_000n, firewall, getLatestBlockhash });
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
    const b64 = await buildPayTransaction({ owner, agent, recipient, amountLamports: 1_000_000n, firewall, getLatestBlockhash });
    const { tx } = decode(b64);
    const tampered = new Uint8Array(tx.messageBytes);
    tampered[tampered.length - 1]! ^= 0xff; // e.g. amount changed
    const sig = tx.signatures[firewall.address]!;
    expect(await verifySignature(firewall.keyPair.publicKey, sig, tampered)).toBe(false);
  });
});

describe('approvals', () => {
  const intent = { to: 'x' as Address, amountLamports: 1n, sourceRef: 'src_1', note: '' };
  const decision = { decision: 'approve' as const, rule: 'page-content', reason: '', matches: [] };

  async function ownerSign(signer: KeyPairSigner, id: string, approved: boolean) {
    const sig = await signBytes(signer.keyPair.privateKey, approvalMessage(id, approved));
    return getBase58Decoder().decode(sig);
  }

  it("accepts the owner's signature and rejects anyone else's", async () => {
    const ownerSigner = await generateKeyPairSigner();
    const intruder = await generateKeyPairSigner();
    const store = new ApprovalStore();
    const { id } = store.create(intent, decision);

    expect(await verifyOwnerSignature(ownerSigner.address, id, true, await ownerSign(ownerSigner, id, true))).toBe(true);
    expect(await verifyOwnerSignature(ownerSigner.address, id, true, await ownerSign(intruder, id, true))).toBe(false);
    // A signature for "reject" cannot be replayed as "approve".
    expect(await verifyOwnerSignature(ownerSigner.address, id, true, await ownerSign(ownerSigner, id, false))).toBe(false);
    expect(await verifyOwnerSignature(ownerSigner.address, id, true, 'not-base58!')).toBe(false);
    expect(await verifyOwnerSignature(ownerSigner.address, id, true, undefined)).toBe(false);
  });

  it('consumes ids once and expires them after 15 minutes', () => {
    let now = 0;
    const store = new ApprovalStore(() => now);
    const a = store.create(intent, decision);
    expect(store.peek(a.id)).toBeDefined();
    store.consume(a.id);
    expect(store.peek(a.id)).toBeUndefined();

    const b = store.create(intent, decision);
    now = 15 * 60 * 1000 + 1;
    expect(store.peek(b.id)).toBeUndefined();
  });

  it('signature bytes are 64 bytes (sanity)', async () => {
    const s = await generateKeyPairSigner();
    const sig = (await signBytes(s.keyPair.privateKey, new Uint8Array([1]))) as SignatureBytes;
    expect(sig.length).toBe(64);
  });
});
