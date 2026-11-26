import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AccountRole,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU64Encoder,
  type Address,
  type Instruction,
} from '@solana/kit';
import { REPO_ROOT } from './env.js';

/** The shared Vault IDL (`shared/vault.json`) — the public interface, nothing secret. */
const IDL = JSON.parse(readFileSync(resolve(REPO_ROOT, 'shared/vault.json'), 'utf8')) as {
  address: Address;
  instructions: { name: string; discriminator: number[] }[];
  errors: { code: number; name: string }[];
};

export const VAULT_PROGRAM = IDL.address;
export const vaultErrorName = (code: number) => IDL.errors.find((e) => e.code === code)?.name ?? `custom ${code}`;

const utf8 = new TextEncoder();

/**
 * Vault `pay` built by the agent itself, WITHOUT a cosigner — what a compromised
 * agent would do to skip the firewall. The optional cosigner slot gets the program
 * address (Anchor's "None").
 */
export async function payWithoutCosigner(owner: Address, agent: Address, recipient: Address, amount: bigint): Promise<Instruction> {
  const [vaultConfig] = await getProgramDerivedAddress({
    programAddress: VAULT_PROGRAM,
    seeds: [utf8.encode('vault'), getAddressEncoder().encode(owner)],
  });
  const [treasury] = await getProgramDerivedAddress({
    programAddress: VAULT_PROGRAM,
    seeds: [utf8.encode('treasury'), getAddressEncoder().encode(vaultConfig)],
  });
  const disc = IDL.instructions.find((i) => i.name === 'pay')!.discriminator;
  return {
    programAddress: VAULT_PROGRAM,
    accounts: [
      { address: vaultConfig, role: AccountRole.WRITABLE },
      { address: treasury, role: AccountRole.WRITABLE },
      { address: agent, role: AccountRole.READONLY_SIGNER },
      { address: recipient, role: AccountRole.WRITABLE },
      { address: VAULT_PROGRAM, role: AccountRole.READONLY },
      { address: '11111111111111111111111111111111' as Address, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([...disc, ...getU64Encoder().encode(amount)]),
  };
}
