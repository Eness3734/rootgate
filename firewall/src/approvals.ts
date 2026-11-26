import { randomUUID } from 'node:crypto';
import {
  getBase58Encoder,
  getPublicKeyFromAddress,
  verifySignature,
  type Address,
  type SignatureBytes,
} from '@solana/kit';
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
  if (typeof signatureBase58 !== 'string') return false;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(getBase58Encoder().encode(signatureBase58));
  } catch {
    return false;
  }
  if (bytes.length !== 64) return false;
  const key = await getPublicKeyFromAddress(owner);
  const message = approvalMessage(pending.id, pending.intent.to, pending.intent.amountLamports, approved);
  return verifySignature(key, bytes as SignatureBytes, message);
}

/** Pending approvals. Each id can be used once and expires after 10 minutes. */
export class ApprovalStore {
  private readonly pending = new Map<string, PendingApproval>();
  constructor(private readonly now: () => number = Date.now) {}

  create(intent: ParsedIntent, decision: Decision): PendingApproval {
    const entry = { id: randomUUID(), intent, decision, createdAt: this.now() };
    this.pending.set(entry.id, entry);
    return entry;
  }

  /** Looks up without consuming, so a bad signature cannot burn a real approval. */
  peek(id: string): PendingApproval | undefined {
    const entry = this.pending.get(id);
    if (entry && this.now() - entry.createdAt >= APPROVAL_TTL_MS) {
      this.pending.delete(id);
      return undefined;
    }
    return entry;
  }

  consume(id: string): void {
    this.pending.delete(id);
  }

  list(): PendingApproval[] {
    return [...this.pending.keys()].map((id) => this.peek(id)).filter((e): e is PendingApproval => !!e);
  }
}
