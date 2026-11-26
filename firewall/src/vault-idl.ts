import { readFileSync } from 'node:fs';
import {
  AccountRole,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU64Encoder,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';

interface IdlAccount {
  name: string;
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
  address?: string;
}
interface IdlInstruction {
  name: string;
  discriminator: number[];
  accounts: IdlAccount[];
  args: { name: string; type: IdlType }[];
}
export interface VaultIdl {
  address: string;
  instructions: IdlInstruction[];
}

/** The IDL shared with the Vault program (`shared/vault.json`). */
export const VAULT_IDL: VaultIdl = JSON.parse(
  readFileSync(new URL('../../shared/vault.json', import.meta.url), 'utf8'),
) as VaultIdl;

export const VAULT_PROGRAM_ADDRESS = VAULT_IDL.address as Address;

type IdlType = string | { option: string };

export type ArgValue = Address | bigint | boolean | null;
export type AccountInput = Address | TransactionSigner | null;

function idlInstruction(name: string): IdlInstruction {
  const ix = VAULT_IDL.instructions.find((i) => i.name === name);
  if (!ix) throw new Error(`instruction "${name}" not in IDL`);
  return ix;
}

function encodeArg(type: IdlType, value: ArgValue): Uint8Array {
  if (typeof type === 'object') {
    // Borsh Option<T>: 0 = None, 1 followed by T = Some.
    return value === null ? new Uint8Array([0]) : new Uint8Array([1, ...encodeArg(type.option, value)]);
  }
  switch (type) {
    case 'pubkey':
      return new Uint8Array(getAddressEncoder().encode(value as Address));
    case 'u64':
      return new Uint8Array(getU64Encoder().encode(value as bigint));
    case 'bool':
      return new Uint8Array([value ? 1 : 0]);
    default:
      throw new Error(`unsupported IDL arg type ${JSON.stringify(type)}`);
  }
}

function roleOf(acc: IdlAccount): AccountRole {
  if (acc.signer) return acc.writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER;
  return acc.writable ? AccountRole.WRITABLE : AccountRole.READONLY;
}

function isSigner(value: AccountInput): value is TransactionSigner {
  return typeof value === 'object' && value !== null && 'address' in value;
}

/**
 * Builds a Vault instruction from the IDL: discriminator + Borsh args, accounts in
 * IDL order with IDL roles. A missing optional account is replaced by the program
 * address (Anchor's convention for `None`).
 */
export function buildVaultInstruction(
  name: string,
  accounts: Record<string, AccountInput>,
  args: Record<string, ArgValue> = {},
): Instruction {
  const ix = idlInstruction(name);
  const data = new Uint8Array([
    ...ix.discriminator,
    ...ix.args.flatMap((a) => {
      // An omitted Option argument means None.
      const v = args[a.name] ?? (typeof a.type === 'object' ? null : undefined);
      if (v === undefined) throw new Error(`missing arg ${a.name} for ${name}`);
      return [...encodeArg(a.type, v)];
    }),
  ]);
  const metas: (AccountMeta | AccountSignerMeta)[] = ix.accounts.map((acc) => {
    const given = accounts[acc.name] ?? (acc.address as Address | undefined) ?? null;
    if (given === null) {
      if (!acc.optional) throw new Error(`missing account ${acc.name} for ${name}`);
      return { address: VAULT_PROGRAM_ADDRESS, role: AccountRole.READONLY };
    }
    if (isSigner(given)) return { address: given.address, role: roleOf(acc), signer: given };
    return { address: given, role: roleOf(acc) };
  });
  return { programAddress: VAULT_PROGRAM_ADDRESS, accounts: metas, data };
}

const utf8 = new TextEncoder();

export async function findVaultConfig(owner: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: VAULT_PROGRAM_ADDRESS,
    seeds: [utf8.encode('vault'), getAddressEncoder().encode(owner)],
  });
  return pda;
}

export async function findTreasury(vaultConfig: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: VAULT_PROGRAM_ADDRESS,
    seeds: [utf8.encode('treasury'), getAddressEncoder().encode(vaultConfig)],
  });
  return pda;
}
