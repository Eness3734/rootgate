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

interface Outcome {
  status: 'approved' | 'rejected';
  /** Firewall-cosigned transaction, built once at approval time (approved only). */
  transaction?: string;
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

  /** Records the owner's decision; the approval can no longer be decided again. */
  resolve(id: string, outcome: { status: 'approved' | 'rejected'; transaction?: string }): void {
    this.pending.delete(id);
    this.outcomes.set(id, { ...outcome, decidedAt: this.now() });
  }

  /** Status for the agent. Undefined for ids this firewall never issued. */
  status(id: string): { status: ApprovalStatus; transaction?: string } | undefined {
    if (!this.created.has(id)) return undefined;
    const outcome = this.outcomes.get(id);
    if (outcome) {
      if (this.now() - outcome.decidedAt >= APPROVAL_TTL_MS) {
        this.outcomes.delete(id);
        return { status: 'expired' };
      }
      return outcome.transaction ? { status: outcome.status, transaction: outcome.transaction } : { status: outcome.status };
    }
    return this.peek(id) ? { status: 'pending' } : { status: 'expired' };
  }

  list(): PendingApproval[] {
    return [...this.pending.keys()].map((id) => this.peek(id)).filter((e): e is PendingApproval => !!e);
  }
}
