import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root (parent of agent/). */
export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/**
 * The only settings the agent knows. It reads exactly these keys (from the
 * environment, else from the repo .env) and nothing else — in particular no
 * other key file path.
 */
const KEYS = ['AGENT_KEYPAIR_PATH', 'RPC_URL', 'FIREWALL_URL', 'DEMO_PORT'] as const;
type Key = (typeof KEYS)[number];

function readDotEnv(): Partial<Record<Key, string>> {
  const file = resolve(REPO_ROOT, '.env');
  if (!existsSync(file)) return {};
  const out: Partial<Record<Key, string>> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && (KEYS as readonly string[]).includes(m[1]!) && m[2]) out[m[1] as Key] = m[2];
  }
  return out;
}

const fileEnv = readDotEnv();
const get = (k: Key) => process.env[k] || fileEnv[k] || '';

const rpcUrl = get('RPC_URL') || 'https://api.devnet.solana.com';
if (/mainnet/i.test(rpcUrl)) throw new Error('Mainnet RPC is not allowed. Devnet only.');

const agentKeyPath = get('AGENT_KEYPAIR_PATH') || 'keys/agent-keypair.json';

export const ENV = {
  agentKeypairPath: isAbsolute(agentKeyPath) ? agentKeyPath : resolve(REPO_ROOT, agentKeyPath),
  rpcUrl,
  firewallUrl: get('FIREWALL_URL') || 'http://127.0.0.1:8787',
  demoPort: get('DEMO_PORT') || '3000',
};

/** URL of a demo site path on its own hostname. */
export function site(host: 'rpc-ucuz' | 'forum-xyz' | 'saldirgan-rpc', path: string): string {
  return `http://${host}.localhost:${ENV.demoPort}${path}`;
}

/** Public vault addresses written by the owner's setup (no secrets). */
export interface VaultInfo {
  programId: string;
  owner: string;
  agent: string;
  vaultConfig: string;
  treasury: string;
}
export function vaultInfo(): VaultInfo {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, 'firewall/config/vault.json'), 'utf8')) as VaultInfo;
}
