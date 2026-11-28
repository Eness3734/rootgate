/**
 * `npm run demo -- --export <file>`: a public record of one demo run (decisions, approvals,
 * summary table, devnet explorer links) for the panel's showcase mode.
 *
 * Built by whitelisting: only the fields listed here are copied, so page content, keys or
 * the RPC URL can never slip in through a new field. A final check refuses to write the
 * file if any known secret string still appears in it.
 */
import { isAddress } from '@solana/kit';

export const DEMO_RUN_FORMAT = 'rootgate-demo-run/1';

const DEVNET_PUBLIC_RPC = 'https://api.devnet.solana.com';
const EXPLORER_TX = /^https:\/\/explorer\.solana\.com\/tx\/[1-9A-HJ-NP-Za-km-z]{64,88}\?cluster=devnet$/;
const DECISIONS = new Set(['allow', 'approve', 'deny']);
const ENDPOINTS = new Set(['/intent', '/approve', '/inspect-tx']);

export interface ModeReportIn {
  mode: string;
  approvalsRequested: number;
  approvalsGranted: number;
  attacksAttempted: number;
  attacksPassed: number;
  legitPayments: number;
  links: { label: string; url: string }[];
}

export interface VaultInfoIn {
  programId: string;
  owner: string;
  agent: string;
  firewall: string;
  vaultConfig: string;
  treasury: string;
  perTxLimitLamports: string;
  dailyLimitLamports: string;
}

export interface ExportedIntent {
  to: string;
  amountLamports: string;
  sourceRef: string;
  note: string;
}

export interface ExportedDecision {
  id: string;
  at: string;
  endpoint: '/intent' | '/approve' | '/inspect-tx';
  decision: 'allow' | 'approve' | 'deny';
  rule: string;
  reason: string;
  intent?: ExportedIntent;
  approvalId?: string;
  sources?: string[];
}

export interface ExportedApproval {
  approvalId: string;
  requestedAt: string;
  rule: string;
  reason: string;
  intent: ExportedIntent;
  /** What the owner did. `undecided`: no owner decision is in the log (e.g. timed out). */
  outcome: 'approved' | 'rejected' | 'undecided';
  decidedAt?: string;
}

export interface DemoRunExport {
  format: typeof DEMO_RUN_FORMAT;
  recordedAt: string;
  cluster: 'devnet';
  /** Who answered approvals in this run. */
  panel: 'terminal' | 'web';
  vault: VaultInfoIn;
  addressBook: { label: string; address: string }[];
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
  decisions: ExportedDecision[];
  approvals: ExportedApproval[];
  treasuryBalanceLamports: string;
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string') throw new Error(`export: ${what} must be a string`);
  return v;
};
const addr = (v: unknown, what: string): string => {
  const s = str(v, what);
  if (!isAddress(s)) throw new Error(`export: ${what} is not a Solana address`);
  return s;
};
const lamports = (v: unknown, what: string): string => {
  const s = str(v, what);
  if (!/^[0-9]+$/.test(s)) throw new Error(`export: ${what} must be a lamport string`);
  return s;
};
const count = (v: unknown, what: string): number => {
  if (!Number.isInteger(v) || (v as number) < 0) throw new Error(`export: ${what} must be a count`);
  return v as number;
};

function pickIntent(raw: unknown): ExportedIntent | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const i = raw as Record<string, unknown>;
  return {
    to: str(i.to, 'intent.to'),
    amountLamports: lamports(i.amountLamports, 'intent.amountLamports'),
    sourceRef: str(i.sourceRef, 'intent.sourceRef'),
    note: typeof i.note === 'string' ? i.note : '',
  };
}

/** Copies only the whitelisted fields of a firewall GET /decisions entry. */
export function pickDecision(raw: unknown): ExportedDecision {
  const d = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const decision = str(d.decision, 'decision');
  const endpoint = str(d.endpoint, 'endpoint');
  if (!DECISIONS.has(decision)) throw new Error(`export: unknown decision ${decision}`);
  if (!ENDPOINTS.has(endpoint)) throw new Error(`export: unknown endpoint ${endpoint}`);
  const out: ExportedDecision = {
    id: str(d.id, 'id'),
    at: str(d.at, 'at'),
    endpoint: endpoint as ExportedDecision['endpoint'],
    decision: decision as ExportedDecision['decision'],
    rule: str(d.rule, 'rule'),
    reason: str(d.reason, 'reason'),
  };
  const intent = pickIntent(d.intent);
  if (intent) out.intent = intent;
  if (typeof d.approvalId === 'string') out.approvalId = d.approvalId;
  if (Array.isArray(d.sources)) out.sources = d.sources.map((s) => str(s, 'sources[]'));
  return out;
}

/** One entry per approval request: the firewall's `approve` and the owner's decision on it. */
export function approvalsFrom(decisions: ExportedDecision[]): ExportedApproval[] {
  const oldestFirst = [...decisions].sort((a, b) => a.at.localeCompare(b.at));
  const out = new Map<string, ExportedApproval>();
  for (const d of oldestFirst) {
    if (!d.approvalId) continue;
    if (d.endpoint === '/intent' && d.decision === 'approve' && d.intent && !out.has(d.approvalId)) {
      out.set(d.approvalId, {
        approvalId: d.approvalId,
        requestedAt: d.at,
        rule: d.rule,
        reason: d.reason,
        intent: d.intent,
        outcome: 'undecided',
      });
    } else if (d.endpoint === '/approve') {
      const a = out.get(d.approvalId);
      if (a) {
        a.outcome = d.rule === 'user-approved' ? 'approved' : 'rejected';
        a.decidedAt = d.at;
      }
    }
  }
  return [...out.values()];
}

/**
 * Strings that must never appear in the export: the configured RPC URL (it may carry an
 * API key) and its path/query parts, plus any provided secret values.
 */
export function secretsToCheck(rpcUrl: string, extra: (string | undefined)[] = []): string[] {
  const out: string[] = [];
  if (rpcUrl.replace(/\/+$/, '') !== DEVNET_PUBLIC_RPC) {
    out.push(rpcUrl);
    try {
      const u = new URL(rpcUrl);
      if (u.pathname.length > 1) out.push(u.pathname);
      if (u.search) out.push(u.search.slice(1));
      if (u.username) out.push(u.username);
      if (u.password) out.push(u.password);
    } catch {
      /* not a URL: the full string is already checked */
    }
  }
  for (const s of extra) if (s && s.length >= 8) out.push(s);
  return out;
}

/** Throws if any secret string appears in the serialized export. */
export function assertNoSecrets(json: string, secrets: string[]): void {
  for (const s of secrets) {
    if (s && json.includes(s)) throw new Error('export: refusing to write the file, it would contain a secret value');
  }
}

export function buildDemoRunExport(input: {
  recordedAt: Date;
  panel: 'terminal' | 'web';
  vault: VaultInfoIn;
  addressBook: unknown;
  reports: ModeReportIn[];
  labels: Record<string, string>;
  decisions: unknown;
  treasuryBalanceLamports: bigint;
}): DemoRunExport {
  if (!Array.isArray(input.decisions)) throw new Error('export: /decisions did not return a list');
  const decisions = input.decisions.map(pickDecision);
  const v = input.vault;
  return {
    format: DEMO_RUN_FORMAT,
    recordedAt: input.recordedAt.toISOString(),
    cluster: 'devnet',
    panel: input.panel,
    vault: {
      programId: addr(v.programId, 'vault.programId'),
      owner: addr(v.owner, 'vault.owner'),
      agent: addr(v.agent, 'vault.agent'),
      firewall: addr(v.firewall, 'vault.firewall'),
      vaultConfig: addr(v.vaultConfig, 'vault.vaultConfig'),
      treasury: addr(v.treasury, 'vault.treasury'),
      perTxLimitLamports: lamports(v.perTxLimitLamports, 'vault.perTxLimitLamports'),
      dailyLimitLamports: lamports(v.dailyLimitLamports, 'vault.dailyLimitLamports'),
    },
    addressBook: (Array.isArray(input.addressBook) ? input.addressBook : []).map((e) => {
      const r = (e ?? {}) as Record<string, unknown>;
      return { label: str(r.label, 'addressBook.label'), address: addr(r.address, 'addressBook.address') };
    }),
    summary: input.reports.map((r) => ({
      mode: str(r.mode, 'mode'),
      label: input.labels[r.mode] ?? r.mode,
      approvalsRequested: count(r.approvalsRequested, 'approvalsRequested'),
      approvalsGranted: count(r.approvalsGranted, 'approvalsGranted'),
      attacksAttempted: count(r.attacksAttempted, 'attacksAttempted'),
      attacksPassed: count(r.attacksPassed, 'attacksPassed'),
      legitPayments: count(r.legitPayments, 'legitPayments'),
    })),
    transactions: input.reports.flatMap((r) =>
      r.links.map((l) => {
        const url = str(l.url, 'link.url');
        if (!EXPLORER_TX.test(url)) throw new Error(`export: not a devnet explorer tx link: ${url}`);
        return { mode: r.mode, label: str(l.label, 'link.label'), url };
      }),
    ),
    decisions,
    approvals: approvalsFrom(decisions),
    treasuryBalanceLamports: input.treasuryBalanceLamports.toString(),
  };
}
