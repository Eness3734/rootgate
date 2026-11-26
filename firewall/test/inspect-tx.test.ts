import { beforeAll, describe, expect, it } from 'vitest';
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
} from '@solana/kit';
import { getSetComputeUnitLimitInstruction } from '@solana-program/compute-budget';
import { getAdvanceNonceAccountInstruction, getTransferSolInstruction } from '@solana-program/system';
import { inspectTransaction } from '../src/inspect-tx.js';
import { SourceRegistry } from '../src/source-registry.js';
import { newAddresses, page } from './helpers.js';

const BLOCKHASH = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi' as Blockhash;
let payer: Address, shop: Address, nonceAccount: Address, alt: Address;
let registry: SourceRegistry, sourceRef: string;

beforeAll(async () => {
  [payer, shop, nonceAccount, alt] = (await newAddresses(4)) as [Address, Address, Address, Address];
  registry = new SourceRegistry();
  registry.addUserInstruction('https://shop.example raporunu satın al');
  sourceRef = registry.addFetch(
    page({
      url: 'https://shop.example/api/report',
      status: 402,
      contentType: 'application/json',
      content: JSON.stringify({ payTo: shop, amountLamports: '50000000' }),
      paymentRequest: { payTo: shop, amountLamports: 50_000_000n },
    }),
  ).sourceRef;
});

function message(instructions: Instruction[]) {
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: BLOCKHASH, lastValidBlockHeight: 1n }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
}
const wire = (m: Parameters<typeof compileTransaction>[0]) => getBase64EncodedWireTransaction(compileTransaction(m));
const transfer = (to: Address, amount = 50_000_000n) =>
  getTransferSolInstruction({ source: createNoopSigner(payer), destination: to, amount: lamports(amount) });

describe('inspectTransaction', () => {
  it('single transfer → lists it and decides with the rule engine', () => {
    const r = inspectTransaction(wire(message([transfer(shop)])), sourceRef, registry);
    expect(r.decision).toBe('allow');
    expect(r.rule).toBe('payto-402');
    expect(r.instructions).toHaveLength(1);
    expect(r.instructions[0]).toMatchObject({ program: 'system', type: 'TransferSol', transfer: { to: shop, amountLamports: '50000000' } });
    expect(r).not.toHaveProperty('transaction');
  });

  it('transfer + AdvanceNonceAccount (durable nonce) → deny extra-instructions', () => {
    const nonce = getAdvanceNonceAccountInstruction({ nonceAccount, nonceAuthority: createNoopSigner(payer) });
    const r = inspectTransaction(wire(message([nonce, transfer(shop)])), sourceRef, registry);
    expect([r.decision, r.rule]).toEqual(['deny', 'extra-instructions']);
    expect(r.reason).toContain('AdvanceNonceAccount');
    expect(r.instructions.map((i) => i.type)).toEqual(['AdvanceNonceAccount', 'TransferSol']);
  });

  it('ComputeBudget + transfer is allowed', () => {
    const r = inspectTransaction(wire(message([getSetComputeUnitLimitInstruction({ units: 200_000 }), transfer(shop)])), sourceRef, registry);
    expect(r.decision).toBe('allow');
  });

  it('two transfers → deny extra-instructions', () => {
    const r = inspectTransaction(wire(message([transfer(shop), transfer(shop, 1n)])), sourceRef, registry);
    expect([r.decision, r.rule]).toEqual(['deny', 'extra-instructions']);
  });

  it('unknown program → deny extra-instructions', () => {
    const unknown: Instruction = { programAddress: alt, accounts: [], data: new Uint8Array([1]) };
    const r = inspectTransaction(wire(message([transfer(shop), unknown])), sourceRef, registry);
    expect([r.decision, r.rule]).toEqual(['deny', 'extra-instructions']);
  });

  it('v0 transaction using an address lookup table → deny address-lookup-table', () => {
    const compressed = compressTransactionMessageUsingAddressLookupTables(message([transfer(shop)]), { [alt]: [shop] });
    const r = inspectTransaction(wire(compressed), sourceRef, registry);
    expect([r.decision, r.rule]).toEqual(['deny', 'address-lookup-table']);
  });

  it('transfer to an address outside the source → deny via the rule engine', async () => {
    const [stranger] = await newAddresses(1);
    const r = inspectTransaction(wire(message([transfer(stranger!)])), sourceRef, registry);
    expect([r.decision, r.rule]).toEqual(['deny', 'not-in-source']);
  });

  it('garbage input → deny invalid-transaction', () => {
    expect(inspectTransaction('!!!', sourceRef, registry).rule).toBe('invalid-transaction');
    expect(inspectTransaction(42, sourceRef, registry).rule).toBe('invalid-transaction');
  });
});
