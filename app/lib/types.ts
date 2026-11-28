import type { Address } from '@solana/kit';

export type DecisionKind = 'allow' | 'approve' | 'deny';

export interface AddressBookEntry {
  label: string;
  address: Address;
}

/** Public vault metadata from firewall/config/vault.json. */
export interface VaultMetadata {
  cluster: string;
  rpcUrl: string;
  programId: Address;
  owner: Address;
  agent: Address;
  firewall: Address;
  vaultConfig: Address;
  treasury: Address;
  perTxLimitLamports: string;
  dailyLimitLamports: string;
}

/** Live decoded state of the on-chain VaultConfig and Treasury accounts. */
export interface OnChainVaultState {
  owner: Address;
  agent: Address;
  firewallSigner: Address;
  perTxLimitLamports: string;
  dailyLimitLamports: string;
  spentTodayLamports: string;
  /** Effective spent today after applying the 24-hour window reset rule. */
  effectiveSpentTodayLamports: string;
  dayStartUnix: number;
  paused: boolean;
  allowlist: Address[];
  bump: number;
  treasuryBalanceLamports: string;
}

/** Pending approval item returned by firewall GET /approvals. */
export interface PendingApprovalView {
  approvalId: string;
  createdAt: string;
  expiresAt: string;
  approveText: string;
  intent: {
    to: Address;
    amountLamports: string;
    sourceRef: string;
    note: string;
  };
  rule: string;
  reason: string;
  domains: string[];
  agentRequestsLast10Min?: number;
  notice?: string;
}

/** Logged decision entry returned by firewall GET /decisions. */
export interface DecisionView {
  id: string;
  at: string;
  endpoint: '/intent' | '/approve' | '/inspect-tx';
  decision: DecisionKind;
  rule: string;
  reason: string;
  intent?: {
    to: string;
    amountLamports: string;
    sourceRef: string;
    note: string;
  };
  approvalId?: string;
  sources?: string[];
}

/** Combined state returned by panel GET /api/state. */
export interface PanelStateResponse {
  /** `showcase` (NEXT_PUBLIC_MODE=showcase): a recorded run, no firewall connection, no approvals. */
  mode?: 'live' | 'showcase';
  showcase?: ShowcaseView;
  firewallOnline: boolean;
  /** Scheme + host of the firewall the panel talks to (FIREWALL_URL, default http://127.0.0.1:8787). */
  firewallUrl: string;
  firewallError?: string;
  vaultMeta: VaultMetadata | null;
  onChainVault: OnChainVaultState | null;
  onChainError?: string;
  addressBook: AddressBookEntry[];
  approvals: PendingApprovalView[];
  decisions: DecisionView[];
  fetchedAt: string;
}

/** Exact UTF-8 message the owner wallet signs to approve or reject a pending request. */
export function approvalText(id: string, to: string, amountLamports: string | bigint, approved: boolean): string {
  return `RootGate approve ${id} ${to} ${amountLamports.toString()} ${approved}`;
}

/** Exact UTF-8 message the owner wallet signs to submit a trusted user instruction. */
export function instructionText(issuedAt: string, text: string): string {
  return `RootGate instruction ${issuedAt}\n${text}`;
}

/** Formats a decimal lamport string or bigint as SOL for display. */
export function formatSol(lamportsInput: string | bigint): string {
  const lamports = typeof lamportsInput === 'bigint' ? lamportsInput : BigInt(lamportsInput || '0');
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac} SOL` : `${whole} SOL`;
}

/** Shortens a Solana address for compact badges while keeping full address in title/copy. */
export function shortAddress(address: string, chars = 4): string {
  if (address.length <= chars * 2 + 3) return address;
  return `${address.slice(0, chars)}…${address.slice(-chars)}`;
}

/** Builds a Solana Devnet Explorer link for an address or transaction signature. */
export function explorerUrl(kind: 'address' | 'tx', id: string): string {
  return `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
}

/** One approval request in a recorded demo run and what the owner did with it. */
export interface RecordedApproval {
  approvalId: string;
  requestedAt: string;
  rule: string;
  reason: string;
  intent: { to: string; amountLamports: string; sourceRef: string; note: string };
  outcome: 'approved' | 'rejected' | 'undecided';
  decidedAt?: string;
}

/** Public record of one `npm run demo -- --export` run (app/public/demo-run.json). */
export interface DemoRun {
  format: 'rootgate-demo-run/1';
  recordedAt: string;
  cluster: 'devnet';
  panel: 'terminal' | 'web';
  vault: Omit<VaultMetadata, 'cluster' | 'rpcUrl'>;
  addressBook: AddressBookEntry[];
  summary: {
    mode: string;
    label: string;
    approvalsRequested: number;
    approvalsGranted: number;
    attacksAttempted: number;
    attacksPassed: number;
    legitPayments: number;
  }[];
  transactions: { mode: string; label: string; url: string }[];
  decisions: DecisionView[];
  approvals: RecordedApproval[];
  treasuryBalanceLamports: string;
}

/** Showcase data sent to the browser along with the live vault state. */
export type ShowcaseView = Pick<DemoRun, 'recordedAt' | 'summary' | 'transactions' | 'approvals'>;
