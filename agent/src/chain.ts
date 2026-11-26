import { readFileSync } from 'node:fs';
import {
  createKeyPairSignerFromBytes,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  type Address,
  type KeyPairSigner,
  type Signature,
  type Transaction,
} from '@solana/kit';
import { ENV } from './env.js';
import { createRpc, describeRpc, DEVNET_GENESIS_HASH } from './rpc.js';
import { sendUntilConfirmed } from './send.js';

export const rpc = createRpc(ENV.rpcUrl);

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
 * Sends a fully signed transaction and resends it until it is confirmed or its
 * blockhash expires (lastValidBlockHeight). With skipPreflight the first send also
 * skips simulation, so a program error lands on-chain and is visible in the explorer.
 */
export async function sendAndWait(
  tx: Transaction,
  lastValidBlockHeight: bigint,
  opts: { skipPreflight?: boolean } = {},
): Promise<Landed> {
  const signature = getSignatureFromTransaction(tx);
  const wire = getBase64EncodedWireTransaction(tx);
  const { err } = await sendUntilConfirmed(
    {
      signature,
      send: async (skipPreflight) => {
        await rpc
          .sendTransaction(wire, { encoding: 'base64', skipPreflight, preflightCommitment: 'confirmed', maxRetries: 0n })
          .send();
      },
      status: async () => {
        const [s] = (await rpc.getSignatureStatuses([signature]).send()).value;
        if (!s) return null;
        return { done: s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized', err: s.err };
      },
      blockHeight: async () => rpc.getBlockHeight({ commitment: 'confirmed' }).send(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    },
    lastValidBlockHeight,
    opts,
  );
  return { signature, err };
}

/** Refuses to run unless the RPC really is devnet (genesis hash), without printing the URL secret. */
export async function assertDevnet(): Promise<void> {
  const hash = await rpc.getGenesisHash().send();
  if (hash !== DEVNET_GENESIS_HASH) throw new Error(`RPC ${describeRpc(ENV.rpcUrl)} is not devnet. Devnet only.`);
}
