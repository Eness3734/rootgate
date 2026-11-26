import { readFileSync } from 'node:fs';
import {
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  type Address,
  type KeyPairSigner,
  type Signature,
  type Transaction,
} from '@solana/kit';
import { ENV } from './env.js';

export const rpc = createSolanaRpc(ENV.rpcUrl);

/** The agent's own key — the only key file this package ever reads. */
export async function loadAgent(): Promise<KeyPairSigner> {
  const bytes = JSON.parse(readFileSync(ENV.agentKeypairPath, 'utf8')) as number[];
  return createKeyPairSignerFromBytes(Uint8Array.from(bytes));
}

export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const balance = async (a: Address) => (await rpc.getBalance(a, { commitment: 'confirmed' }).send()).value;

export interface Landed {
  signature: Signature;
  err: unknown;
}

/**
 * Sends a fully signed transaction and waits until it is confirmed (or failed).
 * With skipPreflight the transaction lands on-chain even if the program rejects it,
 * so the failure is visible in the explorer.
 */
export async function sendAndWait(tx: Transaction, opts: { skipPreflight?: boolean } = {}): Promise<Landed> {
  const signature = getSignatureFromTransaction(tx);
  await rpc
    .sendTransaction(getBase64EncodedWireTransaction(tx), {
      encoding: 'base64',
      skipPreflight: opts.skipPreflight ?? false,
      preflightCommitment: 'confirmed',
    })
    .send();
  for (let i = 0; i < 90; i++) {
    const [status] = (await rpc.getSignatureStatuses([signature]).send()).value;
    if (status && (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized')) {
      return { signature, err: status.err };
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`transaction ${signature} not confirmed after 90s`);
}
