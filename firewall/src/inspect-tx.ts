import {
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Address,
} from '@solana/kit';
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from '@solana-program/compute-budget';
import { SYSTEM_PROGRAM_ADDRESS, SystemInstruction, identifySystemInstruction } from '@solana-program/system';
import { evaluateIntent, type Decision } from './rules.js';
import type { SourceRegistry } from './source-registry.js';

export interface InspectedInstruction {
  index: number;
  programAddress: Address;
  program: 'system' | 'compute-budget' | 'unknown';
  type: string;
  accounts: Address[];
  /** For a System Transfer. */
  transfer?: { from: Address; to: Address; amountLamports: string };
}

export interface InspectResult {
  decision: Decision['decision'];
  rule: string;
  reason: string;
  instructions: InspectedInstruction[];
}

function readU32LE(b: Uint8Array, o: number): number {
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o, true);
}
function readU64LE(b: Uint8Array, o: number): bigint {
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true);
}

function describeInstruction(
  index: number,
  programAddress: Address,
  accounts: Address[],
  data: Uint8Array,
): InspectedInstruction {
  if (programAddress === SYSTEM_PROGRAM_ADDRESS) {
    let type = 'Unknown';
    try {
      type = SystemInstruction[identifySystemInstruction(data)];
    } catch {
      /* unknown system instruction */
    }
    const out: InspectedInstruction = { index, programAddress, program: 'system', type, accounts };
    if (type === 'TransferSol' && data.length === 12 && readU32LE(data, 0) === 2 && accounts.length >= 2) {
      out.transfer = { from: accounts[0]!, to: accounts[1]!, amountLamports: readU64LE(data, 4).toString() };
    }
    return out;
  }
  if (programAddress === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
    return { index, programAddress, program: 'compute-budget', type: 'ComputeBudget', accounts };
  }
  return { index, programAddress, program: 'unknown', type: 'Unknown', accounts };
}

const deny = (rule: string, reason: string, instructions: InspectedInstruction[] = []): InspectResult => ({
  decision: 'deny',
  rule,
  reason,
  instructions,
});

/**
 * Decodes a merchant-built transaction and decides on the payment intent inside it.
 * Allowed: exactly one System Transfer, plus optional ComputeBudget instructions.
 * This function never signs and never returns a transaction.
 */
export function inspectTransaction(base64: unknown, sourceRef: unknown, registry: SourceRegistry): InspectResult {
  if (typeof base64 !== 'string') return deny('invalid-transaction', 'The transaction must be sent as a base64 string.');
  let compiled;
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
    compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  } catch {
    return deny('invalid-transaction', 'The transaction could not be decoded (invalid base64 or transaction format).');
  }

  if (compiled.version !== 'legacy' && compiled.version !== 0) {
    return deny('unsupported-version', `Unsupported transaction version: ${String(compiled.version)}.`);
  }
  const lookups = 'addressTableLookups' in compiled ? (compiled.addressTableLookups ?? []) : [];
  if (lookups.length > 0) {
    return deny('address-lookup-table', 'The transaction uses an address lookup table; the addresses inside it cannot be seen directly.');
  }

  const keys = compiled.staticAccounts;
  const instructions = compiled.instructions.map((ix, i) =>
    describeInstruction(
      i,
      keys[ix.programAddressIndex]!,
      (ix.accountIndices ?? []).map((k) => keys[k]!),
      new Uint8Array(ix.data ?? new Uint8Array()),
    ),
  );

  const extras = instructions.filter((ix) => !ix.transfer && ix.program !== 'compute-budget');
  const transfers = instructions.filter((ix) => ix.transfer);
  if (extras.length > 0 || transfers.length > 1) {
    const names = [...extras.map((ix) => `${ix.program}:${ix.type}`), ...(transfers.length > 1 ? ['extra TransferSol'] : [])];
    return deny(
      'extra-instructions',
      `The transaction has instructions other than a single System Transfer, which are not allowed: ${names.join(', ')}. It will not be signed.`,
      instructions,
    );
  }
  if (transfers.length === 0) {
    return deny('no-transfer', 'The transaction has no System Transfer; no payment intent could be extracted.', instructions);
  }

  const transfer = transfers[0]!.transfer!;
  const d = evaluateIntent({ to: transfer.to, amountLamports: transfer.amountLamports, sourceRef }, registry);
  return {
    decision: d.decision,
    rule: d.rule,
    reason: `The merchant's transaction is never signed as is; the intent was extracted from it (${transfer.to}, ${transfer.amountLamports} lamports). ${d.reason}`,
    instructions,
  };
}
