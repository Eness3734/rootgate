/**
 * Owner tools for the vault (use the owner wallet; agent code must never use these).
 *   npm run pause                      stop all agent payments (Vault set_paused true)
 *   npm run unpause                    allow payments again
 *   npm run withdraw -- <lamports>     move SOL from the treasury back to the owner
 *                                      (works while paused; the treasury keeps its rent floor)
 * Devnet only (checked by genesis hash). Prints only public addresses and the explorer link.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  appendTransactionMessageInstruction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
} from '@solana/kit';
import { formatSol, parseLamports } from '../src/amounts.js';
import { loadConfig, REPO_ROOT } from '../src/config.js';
import { loadKeypairSigner } from '../src/keys.js';
import { assertDevnet, createRpc } from '../src/rpc.js';
import { buildVaultInstruction, findTreasury, findVaultConfig } from '../src/vault-idl.js';
import { explorer, loadEnv, ownerKeypairPath } from './common.js';

loadEnv();
const [command, arg] = process.argv.slice(2);
const usage = 'usage: npm run pause | npm run unpause | npm run withdraw -- <amountLamports>';
if (!command || !['pause', 'unpause', 'withdraw'].includes(command)) {
  console.error(usage);
  process.exit(2);
}

const config = loadConfig();
const rpc = createRpc(config.rpcUrl);
await assertDevnet(rpc, config.rpcUrl);
const owner = await loadKeypairSigner(ownerKeypairPath());
const vault = JSON.parse(readFileSync(resolve(REPO_ROOT, 'firewall/config/vault.json'), 'utf8')) as { owner: Address };
if (owner.address !== vault.owner) throw new Error('OWNER_KEYPAIR_PATH is not the owner in firewall/config/vault.json');
const vaultConfig = await findVaultConfig(owner.address);
const treasury = await findTreasury(vaultConfig);

let ix: Instruction;
let label: string;
if (command === 'withdraw') {
  const amount = parseLamports(arg);
  if (amount === null) {
    console.error(`${usage}\n(amount in lamports, e.g. 100000000 = 0.1 SOL)`);
    process.exit(2);
  }
  ix = buildVaultInstruction('withdraw', { owner, vault_config: vaultConfig, treasury }, { amount });
  label = `withdraw ${formatSol(amount)} → ${owner.address}`;
} else {
  ix = buildVaultInstruction('set_paused', { owner, vault_config: vaultConfig }, { paused: command === 'pause' });
  label = command === 'pause' ? 'pause: agent payments stopped' : 'unpause: agent payments allowed';
}

const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
const signed = await signTransactionMessageWithSigners(
  pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstruction(ix, m),
  ),
);
const sig = getSignatureFromTransaction(signed);
await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: 'base64', preflightCommitment: 'confirmed' }).send();
for (;;) {
  const [s] = (await rpc.getSignatureStatuses([sig]).send()).value;
  if (s?.err) throw new Error(`${command} failed: ${JSON.stringify(s.err)} (${explorer('tx', sig)})`);
  if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') break;
  if ((await rpc.getBlockHeight({ commitment: 'confirmed' }).send()) > lifetime.lastValidBlockHeight) {
    throw new Error(`${command} not confirmed before the blockhash expired; try again`);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
const balance = (await rpc.getBalance(treasury, { commitment: 'confirmed' }).send()).value;
console.log(`${label}\n  ${explorer('tx', sig)}\n  treasury: ${formatSol(balance)}`);
