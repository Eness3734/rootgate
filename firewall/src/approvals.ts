import { randomUUID } from 'node:crypto';
import {
  getBase58Encoder,
  getPublicKeyFromAddress,
  verifySignature,
  type Address,
  type SignatureBytes,
} from '@solana/kit';
import type { Decision, ParsedIntent } from './rules.js';

const TTL_MS = 15 * 60 * 1000;

export interface PendingApproval {
  id: string;
  intent: ParsedIntent;
  decision: Decision;
  createdAt: number;
}

/** The exact bytes the owner's wallet signs to approve or reject a pending payment. */
export function approvalMessage(id: string, approved: boolean): Uint8Array {
  return new TextEncoder().encode(`firewallAgent approve ${id} ${approved}`);
}

export async function verifyOwnerSignature(
  owner: Address,
  id: string,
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
  return verifySignature(key, bytes as SignatureBytes, approvalMessage(id, approved));
}

/** Pending approvals. Each id can be used once; entries expire after 15 minutes. */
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
    if (entry && this.now() - entry.createdAt > TTL_MS) {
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
