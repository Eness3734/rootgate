import type { Address } from '@solana/kit';
import { verifyOwnerMessage } from './owner-signature.js';

/** A signed instruction is valid for 10 minutes after `issuedAt` (1 minute clock skew allowed). */
export const INSTRUCTION_TTL_MS = 10 * 60 * 1000;
const MAX_SKEW_MS = 60 * 1000;

/**
 * The exact text the owner's wallet signs for a user instruction. It contains the
 * instruction itself, so the owner reads what they authorize.
 */
export function instructionText(issuedAt: string, text: string): string {
  return `RootGate instruction ${issuedAt}\n${text}`;
}

export function instructionMessage(issuedAt: string, text: string): Uint8Array {
  return new TextEncoder().encode(instructionText(issuedAt, text));
}

export type InstructionCheck = { ok: true } | { ok: false; status: 400 | 401 | 409; error: string };

/**
 * Accepts a user instruction only if the vault owner signed exactly this text and
 * timestamp, the timestamp is fresh, and the signature was not used before.
 */
export class InstructionVerifier {
  private readonly used = new Set<string>();
  constructor(
    private readonly owner: Address,
    private readonly now: () => number = Date.now,
  ) {}

  async check(text: unknown, issuedAt: unknown, ownerSignature: unknown): Promise<InstructionCheck> {
    if (typeof text !== 'string' || text === '') return { ok: false, status: 400, error: '"text" must be a string' };
    if (typeof ownerSignature !== 'string') {
      return { ok: false, status: 401, error: 'An instruction is not accepted without the owner signature.' };
    }
    if (typeof issuedAt !== 'string' || Number.isNaN(Date.parse(issuedAt))) {
      return { ok: false, status: 400, error: '"issuedAt" must be an ISO date string' };
    }
    const age = this.now() - Date.parse(issuedAt);
    if (age < -MAX_SKEW_MS || age >= INSTRUCTION_TTL_MS) {
      return { ok: false, status: 401, error: 'The instruction signature has expired or its time is invalid.' };
    }
    if (!(await verifyOwnerMessage(this.owner, instructionMessage(issuedAt, text), ownerSignature))) {
      return { ok: false, status: 401, error: 'Invalid owner signature.' };
    }
    if (this.used.has(ownerSignature as string)) {
      return { ok: false, status: 409, error: 'This signed instruction has already been used.' };
    }
    this.used.add(ownerSignature as string);
    return { ok: true };
  }
}
