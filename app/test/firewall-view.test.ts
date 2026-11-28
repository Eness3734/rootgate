import { describe, expect, it } from 'vitest';
import { firewallView, nextSnapshot, panelUnreachable } from '../lib/firewall-view.js';
import type { DecisionView, PanelStateResponse } from '../lib/types.js';

const decision: DecisionView = { id: 'd1', at: '2026-11-27T10:00:00.000Z', endpoint: '/intent', decision: 'deny', rule: 'unknown-source', reason: 'x' };
const base: PanelStateResponse = {
  firewallOnline: true,
  firewallUrl: 'http://127.0.0.1:8787',
  vaultMeta: null,
  onChainVault: null,
  addressBook: [],
  approvals: [],
  decisions: [decision],
  fetchedAt: '2026-11-27T10:00:01.000Z',
};

describe('firewall view', () => {
  it('online: shows the live lists (an empty list really means nothing happened)', () => {
    expect(firewallView({ ...base, decisions: [] }, null)).toEqual({ connection: 'online', approvals: [], decisions: [] });
  });

  it('offline with nothing seen before: offline, not "no decisions"', () => {
    const v = firewallView({ ...base, firewallOnline: false, decisions: [], firewallError: 'No firewall connection (x)' }, null);
    expect(v).toMatchObject({ connection: 'offline', error: 'No firewall connection (x)', lastDecisions: [], lastSeenAt: null });
  });

  it('an offline poll keeps the previous snapshot; the next online poll replaces it', () => {
    const s1 = nextSnapshot(null, base);
    const offline = { ...base, firewallOnline: false, decisions: [], fetchedAt: '2026-11-27T10:05:00.000Z' };
    expect(nextSnapshot(s1, offline)).toBe(s1);
    const restarted = { ...base, decisions: [], fetchedAt: '2026-11-27T10:06:00.000Z' };
    expect(nextSnapshot(s1, restarted)).toEqual({ approvals: [], decisions: [], seenAt: restarted.fetchedAt });
  });

  it('panel server down: never keeps showing the old state as live', () => {
    const s = panelUnreachable(base, 'HTTP 500', new Date('2026-11-27T10:07:00.000Z'));
    expect(s.firewallOnline).toBe(false);
    expect(s.firewallError).toContain('The panel server is not responding');
    expect(s.decisions).toEqual([]);
  });
});
