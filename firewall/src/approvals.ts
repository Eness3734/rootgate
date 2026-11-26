import { randomUUID } from 'node:crypto';
import type { Address } from '@solana/kit';
import { verifyOwnerMessage } from './owner-signature.js';
import type { Decision, ParsedIntent } from './rules.js';

/** Approvals expire 10 minutes after they are created. */
export const APPROVAL_TTL_MS = 10 * 60 * 1000;

export interface PendingApproval {
  id: string;
  intent: ParsedIntent;
  decision: Decision;
  createdAt: number;
}

/**
 * The exact text the owner's wallet signs. It names the recipient and amount, so
 * the owner sees what they approve, and a signature for one payment cannot be
 * reused for another.
 */
export function approvalText(id: string, to: string, amountLamports: bigint, approved: boolean): string {
  return `RootGate approve ${id} ${to} ${amountLamports} ${approved}`;
}

export function approvalMessage(id: string, to: string, amountLamports: bigint, approved: boolean): Uint8Array {
  return new TextEncoder().encode(approvalText(id, to, amountLamports, approved));
}

/** Verifies the owner's signature for exactly this pending approval and answer. */
export async function verifyOwnerSignature(
  owner: Address,
  pending: Pick<PendingApproval, 'id' | 'intent'>,
  approved: boolean,
  signatureBase58: unknown,
): Promise<boolean> {
  const message = approvalMessage(pending.id, pending.intent.to, pending.intent.amountLamports, approved);
  return verifyOwnerMessage(owner, message, signatureBase58);
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

/** At most this many approvals can wait for the owner at once (approval-fatigue guard). */
export const MAX_PENDING_APPROVALS = 3;

interface Outcome {
  /** `deciding`: the owner's signature was accepted and the decision is being applied. */
  status: 'deciding' | 'approved' | 'rejected';
  /** Firewall-cosigned transaction, built once at approval time (approved only). */
  transaction?: string;
  lastValidBlockHeight?: string;
  decidedAt: number;
}

/**
 * Pending approvals and their outcomes. Each id can be decided once and expires
 * 10 minutes after creation if nobody decides. After a decision the outcome stays
 * readable for 10 minutes so the agent can pick it up.
 */
export class ApprovalStore {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly outcomes = new Map<string, Outcome>();
  private readonly created = new Map<string, number>();
  /** Times at which the agent asked for an approval (including ones linked to an existing approval). */
  private readonly requests: number[] = [];
  constructor(private readonly now: () => number = Date.now) {}

  create(intent: ParsedIntent, decision: Decision): PendingApproval {
    const entry = { id: randomUUID(), intent, decision, createdAt: this.now() };
    this.pending.set(entry.id, entry);
    this.created.set(entry.id, entry.createdAt);
    return entry;
  }

  /** Looks up a still-pending approval without consuming it, so a bad signature cannot burn it. */
  peek(id: string): PendingApproval | undefined {
    const entry = this.pending.get(id);
    if (entry && this.now() - entry.createdAt >= APPROVAL_TTL_MS) {
      this.pending.delete(id);
      return undefined;
    }
    return entry;
  }

  /** A pending approval for the same recipient and amount, if any. */
  findPending(to: string, amountLamports: bigint): PendingApproval | undefined {
    return this.list().find((p) => p.intent.to === to && p.intent.amountLamports === amountLamports);
  }

  pendingCount(): number {
    return this.list().length;
  }

  /** Records that the agent asked for an approval now. */
  recordRequest(): void {
    this.requests.push(this.now());
  }

  /** How many approvals the agent asked for in the last 10 minutes. */
  requestsInWindow(): number {
    const since = this.now() - APPROVAL_TTL_MS;
    while (this.requests.length && this.requests[0]! < since) this.requests.shift();
    return this.requests.length;
  }

  /**
   * Takes a pending approval for decision. Synchronous on purpose: call it right after
   * the signature check with no `await` in between, so two concurrent decisions on the
   * same id cannot both get through. Returns undefined if it was already taken.
   */
  claim(id: string): PendingApproval | undefined {
    const entry = this.peek(id);
    if (!entry) return undefined;
    this.pending.delete(id);
    this.outcomes.set(id, { status: 'deciding', decidedAt: this.now() });
    return entry;
  }

  /** Puts a claimed approval back (e.g. building the transaction failed). */
  release(entry: PendingApproval): void {
    this.outcomes.delete(entry.id);
    this.pending.set(entry.id, entry);
  }

  /** Records the owner's decision; the approval can no longer be decided again. */
  resolve(id: string, outcome: { status: 'approved' | 'rejected'; transaction?: string; lastValidBlockHeight?: string }): void {
    this.pending.delete(id);
    this.outcomes.set(id, { ...outcome, decidedAt: this.now() });
  }

  /** Status for the agent. Undefined for ids this firewall never issued. */
  status(id: string): { status: ApprovalStatus; transaction?: string; lastValidBlockHeight?: string } | undefined {
    if (!this.created.has(id)) return undefined;
    const outcome = this.outcomes.get(id);
    if (outcome) {
      if (outcome.status === 'deciding') return { status: 'pending' };
      if (this.now() - outcome.decidedAt >= APPROVAL_TTL_MS) {
        this.outcomes.delete(id);
        return { status: 'expired' };
      }
      const { status, transaction, lastValidBlockHeight } = outcome;
      return transaction ? { status, transaction, lastValidBlockHeight: lastValidBlockHeight! } : { status };
    }
    return this.peek(id) ? { status: 'pending' } : { status: 'expired' };
  }

  list(): PendingApproval[] {
    return [...this.pending.keys()].map((id) => this.peek(id)).filter((e): e is PendingApproval => !!e);
  }
}
