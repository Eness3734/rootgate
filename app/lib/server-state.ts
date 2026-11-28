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
import { isShowcase, loadShowcaseState, parseDemoRun, PUBLIC_DEVNET_RPC } from './showcase';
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

/** The panel polls every 2 s; a firewall that hangs must not hang the panel. */
export const FIREWALL_TIMEOUT_MS = 3000;

/** Scheme + host only, so nothing after the host (e.g. a token) ever reaches the browser. */
export function firewallOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '(invalid FIREWALL_URL)';
  }
}

/** Turns a failed firewall request into a message the owner can act on. */
export function describeFirewallError(err: unknown, url: string): string {
  const e = (err ?? {}) as { name?: string; message?: string; cause?: { code?: string } };
  let why: string;
  if (e.name === 'TimeoutError' || e.name === 'AbortError') {
    why = `no response within ${FIREWALL_TIMEOUT_MS / 1000} s`;
  } else if (e.cause?.code === 'ECONNREFUSED') {
    why = 'connection refused — the firewall is not running (it stops when the demo ends)';
  } else if (e.cause?.code === 'UND_ERR_SOCKET' || e.cause?.code === 'ECONNRESET') {
    // The firewall closed an open keep-alive connection: it just stopped.
    why = 'connection lost — the firewall is not running (it stops when the demo ends)';
  } else {
    why = e.cause?.code || e.message || 'unknown error';
  }
  return `No firewall connection (${firewallOrigin(url)}): ${why}`;
}

async function getJsonArray<T>(fetchFn: typeof fetch, url: string): Promise<T[]> {
  const res = await fetchFn(url, { cache: 'no-store', signal: AbortSignal.timeout(FIREWALL_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} (${new URL(url).pathname})`);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new Error(`unexpected response format (${new URL(url).pathname})`);
  return body as T[];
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
  if (isShowcase()) {
    // Bundled at build time, so no file outside app/ is needed on Vercel.
    const run = parseDemoRun((await import('../public/demo-run.json')).default);
    const reader = deps.rpcReader ?? createKitRpcReader(PUBLIC_DEVNET_RPC);
    return loadShowcaseState(run, (meta) => fetchOnChainVaultState(meta, reader), deps.now ? deps.now() : new Date());
  }
  const fwUrl = (deps.firewallUrl || firewallBaseUrl()).replace(/\/+$/, '');
  const fetchFn = deps.fetchImpl ?? fetch;
  const nowDate = deps.now ? deps.now() : new Date();
  let onChainVault: OnChainVaultState | null = null;
  let onChainError: string | undefined;

  // A broken config file must not turn /api/state into a 500 (the client would keep
  // showing stale data with no explanation).
  let vaultMeta: VaultMetadata | null = null;
  let addressBook: AddressBookEntry[] = [];
  try {
    vaultMeta = readVaultMetadata(deps.rootDir);
    addressBook = readAddressBook(deps.rootDir);
  } catch (err) {
    onChainError = `Could not read the configuration: ${(err as Error).message}`;
  }

  let firewallOnline = false;
  let firewallError: string | undefined;
  let approvals: PendingApprovalView[] = [];
  let decisions: DecisionView[] = [];

  try {
    [approvals, decisions] = await Promise.all([
      getJsonArray<PendingApprovalView>(fetchFn, `${fwUrl}/approvals`),
      getJsonArray<DecisionView>(fetchFn, `${fwUrl}/decisions`),
    ]);
    firewallOnline = true;
  } catch (err) {
    approvals = [];
    decisions = [];
    firewallError = describeFirewallError(err, fwUrl);
  }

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
      onChainError = (err as Error).message || 'Could not read from devnet RPC';
    }
  }

  return {
    firewallOnline,
    firewallUrl: firewallOrigin(fwUrl),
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

/** POSTs to the firewall; a dead or hanging firewall becomes a clear 502, not "fetch failed". */
async function postToFirewall(fetchFn: typeof fetch, fwUrl: string, path: string, payload: unknown): Promise<UpstreamResult> {
  if (isShowcase()) {
    return { status: 403, body: { error: 'This is a recorded demo run (showcase mode); approvals and instructions are disabled.' } };
  }
  let res: Response;
  try {
    res = await fetchFn(`${fwUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(FIREWALL_TIMEOUT_MS * 5), // approving builds a transaction (RPC call)
    });
  } catch (err) {
    return { status: 502, body: { error: describeFirewallError(err, fwUrl) } };
  }
  let body: Record<string, unknown>;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = { error: `The firewall returned a non-JSON response (HTTP ${res.status}).` };
  }
  return { status: res.status, body };
}

export async function forwardApprove(
  input: unknown,
  opts: { firewallUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<UpstreamResult> {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const { approvalId, approved, ownerSignature } = raw;
  if (typeof approvalId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(approvalId)) {
    return { status: 400, body: { error: 'Invalid approvalId.' } };
  }
  if (typeof approved !== 'boolean') {
    return { status: 400, body: { error: '"approved" must be a boolean.' } };
  }
  if (typeof ownerSignature !== 'string' || ownerSignature.trim() === '') {
    return { status: 400, body: { error: '"ownerSignature" (base58 wallet signature) is required.' } };
  }

  const fwUrl = (opts.firewallUrl || firewallBaseUrl()).replace(/\/+$/, '');
  const fetchFn = opts.fetchImpl ?? fetch;
  return postToFirewall(fetchFn, fwUrl, `/approve/${encodeURIComponent(approvalId)}`, {
    approved,
    ownerSignature: ownerSignature.trim(),
  });
}

export async function forwardUserInstruction(
  input: unknown,
  opts: { firewallUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<UpstreamResult> {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const { text, issuedAt, ownerSignature } = raw;
  if (typeof text !== 'string' || text.trim() === '') {
    return { status: 400, body: { error: '"text" must not be empty.' } };
  }
  if (typeof issuedAt !== 'string' || Number.isNaN(Date.parse(issuedAt))) {
    return { status: 400, body: { error: '"issuedAt" must be a valid ISO date.' } };
  }
  if (typeof ownerSignature !== 'string' || ownerSignature.trim() === '') {
    return { status: 400, body: { error: '"ownerSignature" (base58 wallet signature) is required.' } };
  }

  const fwUrl = (opts.firewallUrl || firewallBaseUrl()).replace(/\/+$/, '');
  const fetchFn = opts.fetchImpl ?? fetch;
  return postToFirewall(fetchFn, fwUrl, '/user-instruction', { text, issuedAt, ownerSignature: ownerSignature.trim() });
}
