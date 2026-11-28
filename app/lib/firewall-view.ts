import type { DecisionView, PanelStateResponse, PendingApprovalView } from './types';

/** The last firewall lists the panel saw while the firewall was reachable. */
export interface FirewallSnapshot {
  approvals: PendingApprovalView[];
  decisions: DecisionView[];
  seenAt: string;
}

/**
 * What the approvals and decision sections show. "Offline" must never look like
 * "nothing happened": an empty list is only shown as empty when the firewall is online.
 */
export type FirewallView =
  | { connection: 'online'; approvals: PendingApprovalView[]; decisions: DecisionView[] }
  | {
      connection: 'offline';
      error: string;
      /** Decisions seen before the firewall went away (in-memory log, lost when it stops). */
      lastDecisions: DecisionView[];
      /** Approvals that were pending when the connection dropped; they cannot be decided now. */
      lastApprovals: PendingApprovalView[];
      lastSeenAt: string | null;
    };

/** Keeps the latest snapshot while online; keeps the previous one while offline. */
export function nextSnapshot(prev: FirewallSnapshot | null, state: PanelStateResponse): FirewallSnapshot | null {
  if (!state.firewallOnline) return prev;
  return { approvals: state.approvals, decisions: state.decisions, seenAt: state.fetchedAt };
}

export function firewallView(state: PanelStateResponse, snapshot: FirewallSnapshot | null): FirewallView {
  if (state.firewallOnline) {
    return { connection: 'online', approvals: state.approvals, decisions: state.decisions };
  }
  return {
    connection: 'offline',
    error: state.firewallError || `No firewall connection (${state.firewallUrl})`,
    lastDecisions: snapshot?.decisions ?? [],
    lastApprovals: snapshot?.approvals ?? [],
    lastSeenAt: snapshot?.seenAt ?? null,
  };
}

/** State shown when the panel's own server (/api/state) does not answer. */
export function panelUnreachable(prev: PanelStateResponse, reason: string, now = new Date()): PanelStateResponse {
  return {
    ...prev,
    firewallOnline: false,
    firewallError: `The panel server is not responding (/api/state: ${reason}); firewall status unknown`,
    approvals: [],
    decisions: [],
    fetchedAt: now.toISOString(),
  };
}
