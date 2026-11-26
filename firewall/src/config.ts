import { fileURLToPath } from 'node:url';
import { isAbsolute, resolve } from 'node:path';

/** Repository root (parent of firewall/). Relative paths in .env are resolved from here. */
export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

function fromRoot(p: string): string {
  return isAbsolute(p) ? p : resolve(REPO_ROOT, p);
}

export type FetchMode = 'local' | 'firecrawl';
export type LogMode = 'memory' | 'supabase';

export interface FirewallConfig {
  fetchMode: FetchMode;
  logMode: LogMode;
  rpcUrl: string;
  agentKeypairPath: string;
  firewallKeypairPath: string;
  port: number;
}

const DEVNET_RPC = 'https://api.devnet.solana.com';

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[], fallback: T): T {
  if (value === undefined || value === '') return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`${name} must be one of ${allowed.join(', ')} (got "${value}")`);
}

/** Refuses anything that looks like mainnet; this prototype is devnet/localnet only. */
export function assertNotMainnet(rpcUrl: string): void {
  if (/mainnet/i.test(rpcUrl)) {
    throw new Error('Mainnet RPC is not allowed. Use devnet or localnet.');
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): FirewallConfig {
  const rpcUrl = env.RPC_URL || DEVNET_RPC;
  assertNotMainnet(rpcUrl);
  return {
    fetchMode: oneOf('FETCH_MODE', env.FETCH_MODE, ['local', 'firecrawl'] as const, 'local'),
    logMode: oneOf('LOG_MODE', env.LOG_MODE, ['memory', 'supabase'] as const, 'memory'),
    rpcUrl,
    agentKeypairPath: fromRoot(env.AGENT_KEYPAIR_PATH || 'keys/agent-keypair.json'),
    firewallKeypairPath: fromRoot(env.FIREWALL_KEYPAIR_PATH || 'keys/firewall-keypair.json'),
    port: Number(env.PORT || 8787),
  };
}
