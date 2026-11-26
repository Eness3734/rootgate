import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Address } from '@solana/kit';
import { loadConfig, REPO_ROOT } from './config.js';
import { createDecisionLog } from './decision-log.js';
import { createFetchPage } from './fetch-page.js';
import { loadKeypairSigner } from './keys.js';
import { buildServer } from './server.js';
import { assertDevnet, createRpc, describeRpc } from './rpc.js';
import { loadAddressBook, SourceRegistry } from './source-registry.js';

const envFile = resolve(REPO_ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();
const vaultFile = new URL('../config/vault.json', import.meta.url);
if (!existsSync(vaultFile)) {
  console.error('config/vault.json not found. Run `npm run setup:devnet` first.');
  process.exit(1);
}
const vault = JSON.parse(readFileSync(vaultFile, 'utf8')) as { owner: Address; agent: Address; firewall: Address };
const firewall = await loadKeypairSigner(config.firewallKeypairPath);
if (firewall.address !== vault.firewall) {
  console.error('FIREWALL_KEYPAIR_PATH does not match the firewall signer in config/vault.json.');
  process.exit(1);
}

const rpc = createRpc(config.rpcUrl);
await assertDevnet(rpc, config.rpcUrl);
const app = buildServer({
  registry: new SourceRegistry(loadAddressBook(new URL('../config/address-book.json', import.meta.url).pathname)),
  fetchPage: createFetchPage(config.fetchMode),
  log: createDecisionLog(config.logMode),
  firewall,
  vault,
  // 'confirmed' (not the default 'finalized'): a newer blockhash gives the agent more time to send.
  getLatestBlockhash: async () => (await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()).value,
});

await app.listen({ host: '127.0.0.1', port: config.port });
console.log(`firewallAgent on http://127.0.0.1:${config.port} (fetch=${config.fetchMode}, log=${config.logMode}, rpc=${describeRpc(config.rpcUrl)})`);
console.log(`vault owner ${vault.owner}, agent ${vault.agent}, firewall signer ${firewall.address}`);
