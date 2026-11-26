import { randomUUID } from 'node:crypto';
import type { LogMode } from './config.js';
import type { DecisionKind } from './rules.js';

export interface DecisionEntry {
  id: string;
  at: string;
  endpoint: '/intent' | '/approve' | '/inspect-tx';
  decision: DecisionKind;
  rule: string;
  reason: string;
  intent?: { to: string; amountLamports: string; sourceRef: string; note: string };
  approvalId?: string;
  sources?: string[];
}

export interface DecisionLog {
  logDecision(entry: Omit<DecisionEntry, 'id' | 'at'>): Promise<DecisionEntry>;
  listDecisions(): Promise<DecisionEntry[]>;
}

/** In-memory log (LOG_MODE=memory). Newest first. */
export class MemoryDecisionLog implements DecisionLog {
  private readonly entries: DecisionEntry[] = [];
  async logDecision(entry: Omit<DecisionEntry, 'id' | 'at'>): Promise<DecisionEntry> {
    const full = { id: randomUUID(), at: new Date().toISOString(), ...entry };
    this.entries.unshift(full);
    return full;
  }
  async listDecisions(): Promise<DecisionEntry[]> {
    return [...this.entries];
  }
}

/** Selects the log from LOG_MODE. Supabase is a later plug-in. */
export function createDecisionLog(mode: LogMode): DecisionLog {
  if (mode === 'supabase') {
    throw new Error('LOG_MODE=supabase is not implemented yet; use LOG_MODE=memory');
  }
  return new MemoryDecisionLog();
}
