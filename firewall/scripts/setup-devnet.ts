/**
 * Prepares the devnet demo vault:
 *  1. creates keys/agent-keypair.json and keys/firewall-keypair.json if missing (gitignored only)
 *  2. initializes the Vault with the owner wallet (firewall_signer = firewall key, empty allowlist)
 *  3. deposits 1 SOL and funds the agent with a little SOL for fees
 *  4. creates keys/test-merchant-keypair.json and makes it the only address-book entry
 *  5. writes public addresses to firewall/config/vault.json
 * Only public addresses are printed. Safe to re-run.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import {
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getAddressDecoder,
  getBase64Encoder,
  getSignatureFromTransaction,
  lamports,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import { formatSol } from '../src/amounts.js';
import { loadConfig, REPO_ROOT } from '../src/config.js';
import { createKeypairFileIfMissing, loadKeypairSigner } from '../src/keys.js';
import { buildVaultInstruction, findTreasury, findVaultConfig, VAULT_PROGRAM_ADDRESS } from '../src/vault-idl.js';
import { explorer, loadEnv, ownerKeypairPath } from './common.js';

const SOL = 1_000_000_000n;
const PER_TX_LIMIT = SOL / 10n; // 0.1 SOL
const DAILY_LIMIT = SOL / 2n; // 0.5 SOL
const DEPOSIT = SOL; // 1 SOL
const AGENT_FEE_FUND = SOL / 20n; // 0.05 SOL
const AGENT_MIN_BALANCE = SOL / 50n; // 0.02 SOL

loadEnv();
const config = loadConfig();
if (!/devnet/.test(config.rpcUrl)) {
  throw new Error(`setup-devnet only runs against devnet (RPC_URL=${config.rpcUrl})`);
}

function assertGitIgnored(path: string): void {
  const rel = relative(REPO_ROOT, path);
  try {
    execFileSync('git', ['check-ignore', '-q', rel], { cwd: REPO_ROOT });
  } catch {
    throw new Error(`${rel} is not gitignored; refusing to write a keypair there`);
  }
}

const merchantKeypairPath = resolve(REPO_ROOT, 'keys/test-merchant-keypair.json');

for (const path of [config.agentKeypairPath, config.firewallKeypairPath, merchantKeypairPath]) {
  assertGitIgnored(path);
  const created = createKeypairFileIfMissing(path);
  console.log(`${created ? 'created' : 'exists '} ${relative(REPO_ROOT, path)}`);
}

const owner = await loadKeypairSigner(ownerKeypairPath());
const agent = await loadKeypairSigner(config.agentKeypairPath);
const firewall = await loadKeypairSigner(config.firewallKeypairPath);
const merchant = await loadKeypairSigner(merchantKeypairPath);
console.log(`owner    ${owner.address}`);
console.log(`agent    ${agent.address}`);
console.log(`firewall ${firewall.address}`);
console.log(`merchant ${merchant.address} (test-merchant)`);

// The address book holds only addresses whose keys we control.
writeFileSync(
  resolve(REPO_ROOT, 'firewall/config/address-book.json'),
  JSON.stringify([{ label: 'Test satıcı (test-merchant)', address: merchant.address }], null, 2) + '\n',
);
console.log('wrote firewall/config/address-book.json');

const rpc = createSolanaRpc(config.rpcUrl);
const rpcSubscriptions = createSolanaRpcSubscriptions(config.rpcUrl.replace(/^http/, 'ws'));
const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });

async function send(label: string, payer: KeyPairSigner, instructions: Instruction[]): Promise<void> {
  const { value: lifetime } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  await sendAndConfirm(signed as Parameters<typeof sendAndConfirm>[0], { commitment: 'confirmed' });
  console.log(`${label}: ${explorer('tx', getSignatureFromTransaction(signed))}`);
}

const balance = async (a: Address) => (await rpc.getBalance(a, { commitment: 'confirmed' }).send()).value;

const vaultConfig = await findVaultConfig(owner.address);
const treasury = await findTreasury(vaultConfig);
const existing = (await rpc.getAccountInfo(vaultConfig, { encoding: 'base64', commitment: 'confirmed' }).send()).value;

if (!existing) {
  const ownerBalance = await balance(owner.address);
  const needed = DEPOSIT + AGENT_FEE_FUND + SOL / 50n;
  if (ownerBalance < needed) {
    throw new Error(`owner has ${formatSol(ownerBalance)}, needs about ${formatSol(needed)}; fund it at faucet.solana.com`);
  }
  await send('initialize', owner, [
    buildVaultInstruction(
      'initialize',
      { owner, vault_config: vaultConfig, treasury },
      { agent: agent.address, firewall_signer: firewall.address, per_tx_limit: PER_TX_LIMIT, daily_limit: DAILY_LIMIT },
    ),
  ]);
} else {
  // VaultConfig layout: 8-byte discriminator, owner, agent, firewall_signer, ...
  const data = getBase64Encoder().encode(existing.data[0]);
  const dec = getAddressDecoder();
  const onchainAgent = dec.decode(data.slice(40, 72));
  const onchainFirewall = dec.decode(data.slice(72, 104));
  if (onchainAgent !== agent.address || onchainFirewall !== firewall.address) {
    throw new Error('vault already initialized with different agent/firewall keys; keys/ does not match the chain');
  }
  console.log('vault already initialized, skipping initialize');
}

const rentFloor = (await rpc.getMinimumBalanceForRentExemption(9n).send()) as bigint;
if ((await balance(treasury)) < rentFloor + DEPOSIT) {
  await send('deposit 1 SOL', owner, [
    buildVaultInstruction('deposit', { owner, vault_config: vaultConfig, treasury }, { amount: DEPOSIT }),
  ]);
} else {
  console.log('treasury already holds at least 1 SOL, skipping deposit');
}

if ((await balance(agent.address)) < AGENT_MIN_BALANCE) {
  await send('fund agent fees 0.05 SOL', owner, [
    getTransferSolInstruction({ source: owner, destination: agent.address, amount: lamports(AGENT_FEE_FUND) }),
  ]);
}

const out = {
  cluster: 'devnet',
  rpcUrl: config.rpcUrl,
  programId: VAULT_PROGRAM_ADDRESS,
  owner: owner.address,
  agent: agent.address,
  firewall: firewall.address,
  vaultConfig,
  treasury,
  perTxLimitLamports: PER_TX_LIMIT.toString(),
  dailyLimitLamports: DAILY_LIMIT.toString(),
};
writeFileSync(resolve(REPO_ROOT, 'firewall/config/vault.json'), JSON.stringify(out, null, 2) + '\n');

console.log(`treasury ${formatSol(await balance(treasury))}  ${explorer('address', treasury)}`);
console.log(`agent    ${formatSol(await balance(agent.address))}`);
console.log(`vault    ${explorer('address', vaultConfig)}`);
console.log('wrote firewall/config/vault.json');
