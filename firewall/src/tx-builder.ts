import {
  appendTransactionMessageInstruction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type TransactionSigner,
} from '@solana/kit';
import { buildVaultInstruction, findTreasury, findVaultConfig } from './vault-idl.js';

export interface BlockhashLifetime {
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}
export type GetLatestBlockhash = () => Promise<BlockhashLifetime>;

export interface PayTransactionInput {
  /** Vault owner (derives vault_config). */
  owner: Address;
  /** Agent: fee payer and `agent` signer; signs later, on its own side. */
  agent: Address;
  recipient: Address;
  amountLamports: bigint;
  /** Firewall signer, attached as `cosigner`. */
  firewall: TransactionSigner;
  getLatestBlockhash: GetLatestBlockhash;
}

/**
 * Builds a Vault `pay` transaction, signs it as cosigner only, and returns it as
 * base64 together with its last valid block height (so the agent knows how long it may resend). The agent's signature is left empty. The firewall only ever signs
 * transactions it built itself.
 */
export interface BuiltTransaction {
  /** base64 wire transaction, cosigned by the firewall, agent signature empty. */
  transaction: string;
  /** Last block height at which the blockhash is valid (decimal string). */
  lastValidBlockHeight: string;
}

export async function buildPayTransaction(input: PayTransactionInput): Promise<BuiltTransaction> {
  const vaultConfig = await findVaultConfig(input.owner);
  const treasury = await findTreasury(vaultConfig);
  const ix = buildVaultInstruction(
    'pay',
    {
      vault_config: vaultConfig,
      treasury,
      agent: input.agent,
      recipient: input.recipient,
      cosigner: input.firewall,
    },
    { amount: input.amountLamports },
  );
  const lifetime = await input.getLatestBlockhash();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(input.agent, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstruction(ix, m),
  );
  const signed = await partiallySignTransactionMessageWithSigners(message);
  return { transaction: getBase64EncodedWireTransaction(signed), lastValidBlockHeight: lifetime.lastValidBlockHeight.toString() };
}
