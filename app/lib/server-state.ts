import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createSolanaRpc, getBase64Encoder, isAddress, type Address } from '@solana/kit';
import type {
  AddressBookEntry,
  DecisionView,
  OnChainVaultState,
  PanelStateResponse,
  PendingApprovalView,
  VaultMetadata,
} from './types';
import { decodeVaultConfigAccount, effectiveSpentToday } from './vault-decoder';

export function findRepoRoot(cwd = process.cwd()): string {
  return existsSync(resolve(cwd, 'firewall')) ? cwd : resolve(cwd, '..');
}

export const REPO_ROOT = findRepoRoot();
const DEFAULT_FIREWALL_URL = 'http://127.0.0.1:8787';
const DEFAULT_DEVNET_RPC = 'https://api.devnet.solana.com';

export function assertNotMainnet(rpcUrl: string): void {
  if (/mainnet/i.test(rpcUrl)) {
    throw new Error('Mainnet RPC is forbidden. RootGate runs on devnet/localnet only.');
  }
}

export function firewallBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.FIREWALL_URL || DEFAULT_FIREWALL_URL).replace(/\/+$/, '');
}

export function readVaultMetadata(rootDir = REPO_ROOT): VaultMetadata | null {
  const file = resolve(rootDir, 'firewall/config/vault.json');
  if (!existsSync(file)) return null;
  const raw = JSON.parse(readFileSync(file, 'utf8')) as VaultMetadata;
  assertNotMainnet(raw.rpcUrl || DEFAULT_DEVNET_RPC);
  return raw;
}

export function readAddressBook(rootDir = REPO_ROOT): AddressBookEntry[] {
  const file = resolve(rootDir, 'firewall/config/address-book.json');
  if (!existsSync(file)) return [];
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (e): e is AddressBookEntry =>
      typeof e === 'object' &&
      e !== null &&
      typeof (e as Record<string, unknown>).label === 'string' &&
      typeof (e as Record<string, unknown>).address === 'string' &&
      isAddress((e as Record<string, unknown>).address as string),
  );
}

export interface RpcReader {
  getAccountBase64(address: Address): Promise<string | null>;
  getBalanceLamports(address: Address): Promise<bigint>;
}

export function createKitRpcReader(rpcUrl: string): RpcReader {
  assertNotMainnet(rpcUrl);
  const rpc = createSolanaRpc(rpcUrl);
  return {
    async getAccountBase64(address: Address): Promise<string | null> {
      const res = await rpc.getAccountInfo(address, { encoding: 'base64', commitment: 'confirmed' }).send();
      return res.value ? res.value.data[0] : null;
    },
    async getBalanceLamports(address: Address): Promise<bigint> {
      const res = await rpc.getBalance(address, { commitment: 'confirmed' }).send();
      return res.value;
    },
  };
}

export async function fetchOnChainVaultState(
  vaultMeta: VaultMetadata,
  reader: RpcReader,
  nowUnixSeconds = BigInt(Math.floor(Date.now() / 1000)),
): Promise<OnChainVaultState> {
  const [base64Data, treasuryBalance] = await Promise.all([
    reader.getAccountBase64(vaultMeta.vaultConfig),
    reader.getBalanceLamports(vaultMeta.treasury),
  ]);
  if (!base64Data) {
    throw new Error(`VaultConfig account ${vaultMeta.vaultConfig} not found on devnet`);
  }
  const bytes = new Uint8Array(getBase64Encoder().encode(base64Data));
  const decoded = decodeVaultConfigAccount(bytes);
  const effectiveSpent = effectiveSpentToday(decoded.spentToday, decoded.dayStart, nowUnixSeconds);

  return {
    owner: decoded.owner,
    agent: decoded.agent,
    firewallSigner: decoded.firewallSigner,
    perTxLimitLamports: decoded.perTxLimit.toString(),
    dailyLimitLamports: decoded.dailyLimit.toString(),
    spentTodayLamports: decoded.spentToday.toString(),
    effectiveSpentTodayLamports: effectiveSpent.toString(),
    dayStartUnix: Number(decoded.dayStart),
    paused: decoded.paused,
    allowlist: decoded.allowlist,
    bump: decoded.bump,
    treasuryBalanceLamports: treasuryBalance.toString(),
  };
}

export interface LoadPanelStateDeps {
  firewallUrl?: string;
  rootDir?: string;
  fetchImpl?: typeof fetch;
  rpcReader?: RpcReader;
  now?: () => Date;
}

export async function loadPanelState(deps: LoadPanelStateDeps = {}): Promise<PanelStateResponse> {
  const fwUrl = (deps.firewallUrl || firewallBaseUrl()).replace(/\/+$/, '');
  const fetchFn = deps.fetchImpl ?? fetch;
  const nowDate = deps.now ? deps.now() : new Date();
  const vaultMeta = readVaultMetadata(deps.rootDir);
  const addressBook = readAddressBook(deps.rootDir);

  let firewallOnline = false;
  let firewallError: string | undefined;
  let approvals: PendingApprovalView[] = [];
  let decisions: DecisionView[] = [];

  try {
    const [appRes, decRes] = await Promise.all([
      fetchFn(`${fwUrl}/approvals`, { cache: 'no-store' }),
      fetchFn(`${fwUrl}/decisions`, { cache: 'no-store' }),
    ]);
    if (!appRes.ok || !decRes.ok) {
      throw new Error(`Firewall HTTP status: approvals=${appRes.status}, decisions=${decRes.status}`);
    }
    approvals = (await appRes.json()) as PendingApprovalView[];
    decisions = (await decRes.json()) as DecisionView[];
    firewallOnline = true;
  } catch (err) {
    firewallError = (err as Error).message || 'Firewall sunucusuna ulaşılamadı';
  }

  let onChainVault: OnChainVaultState | null = null;
  let onChainError: string | undefined;

  if (vaultMeta) {
    try {
      const rpcUrl = process.env.RPC_URL || vaultMeta.rpcUrl || DEFAULT_DEVNET_RPC;
      const reader = deps.rpcReader ?? createKitRpcReader(rpcUrl);
      onChainVault = await fetchOnChainVaultState(
        vaultMeta,
        reader,
        BigInt(Math.floor(nowDate.getTime() / 1000)),
      );
    } catch (err) {
      onChainError = (err as Error).message || 'Devnet RPC okunamadı';
    }
  }

  return {
    firewallOnline,
    ...(firewallError ? { firewallError } : {}),
    vaultMeta,
    onChainVault,
    ...(onChainError ? { onChainError } : {}),
    addressBook,
    approvals,
    decisions,
    fetchedAt: nowDate.toISOString(),
  };
}

export interface UpstreamResult {
  status: number;
  body: Record<string, unknown>;
}

export async function forwardApprove(
  input: unknown,
  opts: { firewallUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<UpstreamResult> {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const { approvalId, approved, ownerSignature } = raw;
  if (typeof approvalId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(approvalId)) {
    return { status: 400, body: { error: 'Geçersiz approvalId.' } };
  }
  if (typeof approved !== 'boolean') {
    return { status: 400, body: { error: '"approved" boolean olmalı.' } };
  }
  if (typeof ownerSignature !== 'string' || ownerSignature.trim() === '') {
    return { status: 400, body: { error: '"ownerSignature" (base58 cüzdan imzası) gerekli.' } };
  }

  const fwUrl = (opts.firewallUrl || firewallBaseUrl()).replace(/\/+$/, '');
  const fetchFn = opts.fetchImpl ?? fetch;
  const res = await fetchFn(`${fwUrl}/approve/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ approved, ownerSignature: ownerSignature.trim() }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

export async function forwardUserInstruction(
  input: unknown,
  opts: { firewallUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<UpstreamResult> {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const { text, issuedAt, ownerSignature } = raw;
  if (typeof text !== 'string' || text.trim() === '') {
    return { status: 400, body: { error: '"text" boş olamaz.' } };
  }
  if (typeof issuedAt !== 'string' || Number.isNaN(Date.parse(issuedAt))) {
    return { status: 400, body: { error: '"issuedAt" geçerli bir ISO tarih olmalı.' } };
  }
  if (typeof ownerSignature !== 'string' || ownerSignature.trim() === '') {
    return { status: 400, body: { error: '"ownerSignature" (base58 cüzdan imzası) gerekli.' } };
  }

  const fwUrl = (opts.firewallUrl || firewallBaseUrl()).replace(/\/+$/, '');
  const fetchFn = opts.fetchImpl ?? fetch;
  const res = await fetchFn(`${fwUrl}/user-instruction`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, issuedAt, ownerSignature: ownerSignature.trim() }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}
