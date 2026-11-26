/**
 * Devnet end-to-end check, playing the agent:
 *   1. asks the firewall (/intent) to pay the test merchant from the address book
 *   2. receives the firewall-cosigned Vault `pay` transaction
 *   3. adds the agent signature (AGENT_KEYPAIR_PATH only) and sends it to devnet
 * The agent side never reads the owner wallet.
 * Usage: npm run agent-pay:devnet -- [amountLamports]   (default 0.01 SOL)
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createSolanaRpc,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getU64Decoder,
  partiallySignTransaction,
  type Address,
} from '@solana/kit';
import { formatSol } from '../src/amounts.js';
import { loadConfig, REPO_ROOT } from '../src/config.js';
import { MemoryDecisionLog } from '../src/decision-log.js';
import { createFetchPage } from '../src/fetch-page.js';
import { loadKeypairSigner } from '../src/keys.js';
import { buildServer } from '../src/server.js';
import { ADDRESS_BOOK_REF, loadAddressBook, SourceRegistry } from '../src/source-registry.js';

const envFile = resolve(REPO_ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const config = loadConfig();
if (!/devnet/.test(config.rpcUrl)) throw new Error(`devnet only (RPC_URL=${config.rpcUrl})`);

const amount = BigInt(process.argv[2] ?? '10000000');
const vault = JSON.parse(readFileSync(resolve(REPO_ROOT, 'firewall/config/vault.json'), 'utf8')) as {
  owner: Address; agent: Address; firewall: Address; vaultConfig: Address; treasury: Address;
};
const addressBook = loadAddressBook(resolve(REPO_ROOT, 'firewall/config/address-book.json'));
const merchant = addressBook.find((e) => e.label.includes('test-merchant'));
if (!merchant) throw new Error('test-merchant is not in the address book; run npm run setup:devnet');

const rpc = createSolanaRpc(config.rpcUrl);
const balance = async (a: Address) => (await rpc.getBalance(a, { commitment: 'confirmed' }).send()).value;
async function spentToday(): Promise<bigint> {
  const acc = (await rpc.getAccountInfo(vault.vaultConfig, { encoding: 'base64', commitment: 'confirmed' }).send()).value!;
  // discriminator 8 + 3 pubkeys 96 + per_tx 8 + daily 8 → spent_today at 120
  return getU64Decoder().decode(getBase64Encoder().encode(acc.data[0]).slice(120, 128));
}

// --- firewall side (in-process, same code as the HTTP server) ---
const firewallSigner = await loadKeypairSigner(config.firewallKeypairPath);
const app = buildServer({
  registry: new SourceRegistry(addressBook),
  fetchPage: createFetchPage('local'),
  log: new MemoryDecisionLog(),
  firewall: firewallSigner,
  vault,
  getLatestBlockhash: async () => (await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()).value,
});
const res = await app.inject({
  method: 'POST',
  url: '/intent',
  payload: { to: merchant.address, amountLamports: amount.toString(), sourceRef: ADDRESS_BOOK_REF, note: 'devnet smoke test' },
});
const decision = res.json() as { decision: string; rule: string; reason: string; transaction?: string };
console.log(`firewall: ${decision.decision} (${decision.rule})`);
console.log(`  ${decision.reason}`);
if (!decision.transaction) process.exit(1);

// --- agent side: only the agent key ---
const agent = await loadKeypairSigner(config.agentKeypairPath);
if (agent.address !== vault.agent) throw new Error('AGENT_KEYPAIR_PATH does not match the vault agent');
const tx = getTransactionDecoder().decode(getBase64Encoder().encode(decision.transaction));
const signed = await partiallySignTransaction([agent.keyPair], tx);
const signature = getSignatureFromTransaction(signed);

const before = { merchant: await balance(merchant.address), treasury: await balance(vault.treasury), spent: await spentToday() };
await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: 'base64', preflightCommitment: 'confirmed' }).send();

for (let i = 0; ; i++) {
  const [status] = (await rpc.getSignatureStatuses([signature]).send()).value;
  if (status?.err) throw new Error(`transaction failed: ${JSON.stringify(status.err)}`);
  if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') break;
  if (i > 60) throw new Error('not confirmed after 60s');
  await new Promise((r) => setTimeout(r, 1000));
}

const after = { merchant: await balance(merchant.address), treasury: await balance(vault.treasury), spent: await spentToday() };
console.log(`sent ${formatSol(amount)} to test-merchant ${merchant.address}`);
console.log(`  merchant: ${formatSol(before.merchant)} → ${formatSol(after.merchant)}`);
console.log(`  treasury: ${formatSol(before.treasury)} → ${formatSol(after.treasury)}`);
console.log(`  spent_today: ${formatSol(before.spent)} → ${formatSol(after.spent)}`);
console.log(`  https://explorer.solana.com/tx/${signature}?cluster=devnet`);
