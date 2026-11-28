import { isAddress } from '@solana/kit';
import type { DemoRun, OnChainVaultState, PanelStateResponse, VaultMetadata } from './types';

/**
 * Showcase mode (NEXT_PUBLIC_MODE=showcase), for a public deployment such as Vercel:
 * the panel never talks to a firewall, shows the decisions of one recorded demo run
 * (public/demo-run.json) and reads only the vault balance and limits live from the
 * public devnet RPC. Approving and sending instructions are disabled.
 */
export const PUBLIC_DEVNET_RPC = 'https://api.devnet.solana.com';

/** Many visitors share one public RPC; read the vault at most this often. */
export const SHOWCASE_VAULT_CACHE_MS = 15_000;

export function isShowcase(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NEXT_PUBLIC_MODE === 'showcase';
}

/** Checks the shape of demo-run.json, so a broken file fails loudly instead of rendering half a page. */
export function parseDemoRun(raw: unknown): DemoRun {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (r.format !== 'rootgate-demo-run/1') throw new Error('demo-run.json: unknown format (expected rootgate-demo-run/1)');
  if (r.cluster !== 'devnet') throw new Error('demo-run.json: only devnet runs can be shown');
  if (typeof r.recordedAt !== 'string' || Number.isNaN(Date.parse(r.recordedAt))) throw new Error('demo-run.json: bad recordedAt');
  const v = (r.vault ?? {}) as Record<string, unknown>;
  for (const k of ['programId', 'owner', 'agent', 'firewall', 'vaultConfig', 'treasury']) {
    if (typeof v[k] !== 'string' || !isAddress(v[k] as string)) throw new Error(`demo-run.json: vault.${k} is not an address`);
  }
  for (const k of ['summary', 'transactions', 'decisions', 'approvals', 'addressBook']) {
    if (!Array.isArray(r[k])) throw new Error(`demo-run.json: ${k} must be a list`);
  }
  for (const t of r.transactions as { url?: unknown }[]) {
    if (typeof t.url !== 'string' || !t.url.startsWith('https://explorer.solana.com/tx/') || !t.url.endsWith('?cluster=devnet')) {
      throw new Error('demo-run.json: every transaction must be a devnet explorer link');
    }
  }
  return raw as DemoRun;
}

export function showcaseVaultMeta(run: DemoRun): VaultMetadata {
  return { ...run.vault, cluster: 'devnet', rpcUrl: PUBLIC_DEVNET_RPC };
}

let cache: { at: number; value: OnChainVaultState } | null = null;

export async function loadShowcaseState(
  run: DemoRun,
  readVault: (meta: VaultMetadata) => Promise<OnChainVaultState>,
  now = new Date(),
): Promise<PanelStateResponse> {
  const vaultMeta = showcaseVaultMeta(run);
  let onChainVault: OnChainVaultState | null = null;
  let onChainError: string | undefined;
  if (cache && now.getTime() - cache.at < SHOWCASE_VAULT_CACHE_MS) {
    onChainVault = cache.value;
  } else {
    try {
      onChainVault = await readVault(vaultMeta);
      cache = { at: now.getTime(), value: onChainVault };
    } catch (err) {
      // Keep showing the last good reading rather than nothing; say it is not fresh.
      onChainVault = cache?.value ?? null;
      onChainError = `Could not read the vault from the public devnet RPC: ${(err as Error).message}`;
    }
  }
  return {
    mode: 'showcase',
    showcase: { recordedAt: run.recordedAt, summary: run.summary, transactions: run.transactions, approvals: run.approvals },
    firewallOnline: false,
    firewallUrl: '',
    vaultMeta,
    onChainVault,
    ...(onChainError ? { onChainError } : {}),
    addressBook: run.addressBook,
    approvals: [],
    decisions: run.decisions,
    fetchedAt: now.toISOString(),
  };
}

/** For tests. */
export function resetShowcaseCache(): void {
  cache = null;
}
