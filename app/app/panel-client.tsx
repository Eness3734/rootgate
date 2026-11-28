'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Address } from '@solana/kit';
import {
  approvalText,
  explorerUrl,
  formatSol,
  instructionText,
  shortAddress,
  type DecisionKind,
  type PanelStateResponse,
  type PendingApprovalView,
} from '@/lib/types';
import { firewallView, nextSnapshot, panelUnreachable, type FirewallSnapshot } from '@/lib/firewall-view';
import { connectBrowserWallet, detectBrowserWallet, signUtf8WithProvider } from '@/lib/wallet';
import { ShowcaseApprovals, ShowcaseBanner, ShowcaseSummary } from './showcase-view';

/** Showcase reads only the vault from a shared public RPC; refresh slowly. */
const SHOWCASE_REFRESH_MS = 15_000;

const cardStyle: React.CSSProperties = {
  backgroundColor: '#111827',
  border: '1px solid #1f2937',
  borderRadius: 10,
  padding: 18,
  marginBottom: 18,
};

const monoStyle: React.CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
};

const btnBase: React.CSSProperties = {
  padding: '8px 14px',
  borderRadius: 6,
  border: '1px solid transparent',
  fontWeight: 600,
  fontSize: 13,
  cursor: 'pointer',
};

function decisionBadge(decision: DecisionKind) {
  const palette: Record<DecisionKind, { bg: string; fg: string; border: string }> = {
    allow: { bg: '#064e3b', fg: '#6ee7b7', border: '#059669' },
    approve: { bg: '#78350f', fg: '#fcd34d', border: '#d97706' },
    deny: { bg: '#7f1d1d', fg: '#fca5a5', border: '#dc2626' },
  };
  const c = palette[decision];
  return (
    <span
      style={{
        ...monoStyle,
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: 4,
        fontSize: 12,
        fontWeight: 700,
        backgroundColor: c.bg,
        color: c.fg,
        border: `1px solid ${c.border}`,
        textTransform: 'uppercase',
      }}
    >
      {decision}
    </span>
  );
}

export function PanelClient({ initial }: { initial: PanelStateResponse }) {
  const [state, setState] = useState<PanelStateResponse>(initial);
  const showcaseMode = initial.mode === 'showcase';
  // Last lists seen while the firewall was reachable; shown (marked stale) after it stops.
  const [snapshot, setSnapshot] = useState<FirewallSnapshot | null>(() => nextSnapshot(null, initial));
  const inFlight = useRef(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [walletAddress, setWalletAddress] = useState<Address | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // User instruction form state
  const [instrInput, setInstrInput] = useState('Buy RPC access from http://rpc-ucuz.localhost:3000');
  const [cliInstrJson, setCliInstrJson] = useState('');
  const [showCliInstr, setShowCliInstr] = useState(false);

  // Per-approval manual CLI signature state
  const [manualSig, setManualSig] = useState<Record<string, string>>({});
  const [openCliBox, setOpenCliBox] = useState<Record<string, boolean>>({});

  // Decision filter
  const [filter, setFilter] = useState<'all' | DecisionKind>('all');

  const refresh = useCallback(async () => {
    if (inFlight.current) return; // a slow poll must not pile up behind the 2 s timer
    inFlight.current = true;
    try {
      const res = await fetch('/api/state', { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = (await res.json()) as PanelStateResponse;
      setState(next);
      setSnapshot((prev) => nextSnapshot(prev, next));
    } catch (err) {
      // Never keep showing old data as if it were live.
      setState((prev) => panelUnreachable(prev, (err as Error).message || 'no connection'));
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(refresh, showcaseMode ? SHOWCASE_REFRESH_MS : 2000);
    return () => clearInterval(timer);
  }, [autoRefresh, refresh, showcaseMode]);

  const ownerAddress = state.onChainVault?.owner ?? state.vaultMeta?.owner ?? null;
  const walletMatchesOwner = walletAddress && ownerAddress ? walletAddress === ownerAddress : false;

  async function handleConnectWallet() {
    setStatusBanner(null);
    try {
      const addr = await connectBrowserWallet();
      setWalletAddress(addr);
      setStatusBanner({
        kind: ownerAddress && addr !== ownerAddress ? 'err' : 'ok',
        text:
          ownerAddress && addr !== ownerAddress
            ? `Wallet connected (${addr}), but it does not match the Vault owner (${ownerAddress}).`
            : `Owner wallet connected: ${addr}`,
      });
    } catch (err) {
      setStatusBanner({ kind: 'err', text: (err as Error).message });
    }
  }

  async function submitApproval(approvalId: string, approved: boolean, signature: string) {
    const res = await fetch('/api/approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalId, approved, ownerSignature: signature }),
    });
    const body = (await res.json()) as { decision?: string; rule?: string; reason?: string; error?: string };
    if (!res.ok) {
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    setStatusBanner({
      kind: 'ok',
      text: `${approved ? 'Approved' : 'Rejected'} (${body.rule ?? ''}): ${body.reason ?? ''}`,
    });
    await refresh();
  }

  async function handleWalletDecision(item: PendingApprovalView, approved: boolean) {
    setStatusBanner(null);
    setBusyId(item.approvalId);
    try {
      const provider = detectBrowserWallet();
      if (!provider) {
        throw new Error('No browser wallet found. Install a wallet extension or use the CLI signature field below.');
      }
      if (!walletAddress) {
        const addr = await connectBrowserWallet(provider);
        setWalletAddress(addr);
      }
      const msg = approvalText(item.approvalId, item.intent.to, item.intent.amountLamports, approved);
      const signature = await signUtf8WithProvider(provider, msg);
      await submitApproval(item.approvalId, approved, signature);
    } catch (err) {
      setStatusBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  }

  async function handleManualDecision(item: PendingApprovalView, approved: boolean) {
    setStatusBanner(null);
    const sig = (manualSig[item.approvalId] ?? '').trim();
    if (!sig) {
      setStatusBanner({ kind: 'err', text: 'Please enter the base58 signature.' });
      return;
    }
    setBusyId(item.approvalId);
    try {
      await submitApproval(item.approvalId, approved, sig);
    } catch (err) {
      setStatusBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  }

  async function handleWalletInstruction(e: React.FormEvent) {
    e.preventDefault();
    setStatusBanner(null);
    const text = instrInput.trim();
    if (!text) return;
    setBusyId('instruct');
    try {
      const provider = detectBrowserWallet();
      if (!provider) {
        throw new Error('No browser wallet found. Connect a wallet or use the "Paste CLI-signed JSON" option.');
      }
      if (!walletAddress) {
        const addr = await connectBrowserWallet(provider);
        setWalletAddress(addr);
      }
      const issuedAt = new Date().toISOString();
      const msg = instructionText(issuedAt, text);
      const ownerSignature = await signUtf8WithProvider(provider, msg);
      const res = await fetch('/api/instruct', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, issuedAt, ownerSignature }),
      });
      const body = (await res.json()) as { sourceRef?: string; error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setStatusBanner({
        kind: 'ok',
        text: `Signed user instruction recorded (${body.sourceRef}): "${text}"`,
      });
      await refresh();
    } catch (err) {
      setStatusBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  }

  async function handleCliInstructionSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatusBanner(null);
    setBusyId('instruct-cli');
    try {
      const parsed = JSON.parse(cliInstrJson) as { text?: string; issuedAt?: string; ownerSignature?: string };
      const res = await fetch('/api/instruct', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const body = (await res.json()) as { sourceRef?: string; error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setStatusBanner({
        kind: 'ok',
        text: `Signed user instruction recorded (${body.sourceRef}): "${parsed.text}"`,
      });
      setCliInstrJson('');
      await refresh();
    } catch (err) {
      setStatusBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyId(null);
    }
  }

  const vault = state.onChainVault;
  const meta = state.vaultMeta;
  const spentLamports = BigInt(vault?.effectiveSpentTodayLamports ?? '0');
  const dailyLamports = BigInt(vault?.dailyLimitLamports ?? meta?.dailyLimitLamports ?? '1');
  const spentPct = dailyLamports > 0n ? Math.min(100, Number((spentLamports * 100n) / dailyLamports)) : 0;

  const view = firewallView(state, snapshot);
  const showcase = showcaseMode ? (state.showcase ?? null) : null;
  const shownDecisions = showcase ? state.decisions : view.connection === 'online' ? view.decisions : view.lastDecisions;
  const liveApprovals = view.connection === 'online' ? view.approvals : [];
  const filteredDecisions =
    filter === 'all' ? shownDecisions : shownDecisions.filter((d) => d.decision === filter);
  const seenAtText = view.connection === 'offline' && view.lastSeenAt
    ? new Date(view.lastSeenAt).toLocaleTimeString('en-GB')
    : null;

  return (
    <div>
      {/* Header */}
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
          marginBottom: 20,
          paddingBottom: 16,
          borderBottom: '1px solid #1f2937',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800, color: '#f9fafb' }}>RootGate Control Panel</h1>
            <span
              style={{
                ...monoStyle,
                fontSize: 12,
                padding: '2px 8px',
                borderRadius: 4,
                backgroundColor: '#1e3a8a',
                color: '#93c5fd',
                border: '1px solid #3b82f6',
              }}
            >
              DEVNET
            </span>
            <span
              style={{
                ...monoStyle,
                fontSize: 12,
                padding: '2px 8px',
                borderRadius: 4,
                backgroundColor: showcase ? '#1e3a8a' : state.firewallOnline ? '#064e3b' : '#7f1d1d',
                color: showcase ? '#93c5fd' : state.firewallOnline ? '#6ee7b7' : '#fca5a5',
              }}
            >
              {showcase ? 'RECORDED RUN' : state.firewallOnline ? 'FIREWALL ONLINE' : 'FIREWALL OFFLINE'}
            </span>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#9ca3af' }}>
            Deterministic payment firewall · &ldquo;Where did this address come from?&rdquo;
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <label style={{ fontSize: 13, color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            {showcaseMode ? 'Live vault refresh (15 s)' : 'Live refresh (2 s)'}
          </label>
          <button
            type="button"
            onClick={refresh}
            style={{ ...btnBase, backgroundColor: '#1f2937', color: '#e5e7eb', borderColor: '#374151' }}
          >
            Refresh
          </button>
          {!showcaseMode && (
          <button
            type="button"
            onClick={handleConnectWallet}
            style={{
              ...btnBase,
              backgroundColor: walletAddress ? (walletMatchesOwner ? '#065f46' : '#92400e') : '#2563eb',
              color: '#ffffff',
            }}
          >
            {walletAddress
              ? `Wallet: ${shortAddress(walletAddress)}${walletMatchesOwner ? ' (Owner)' : ' (Not owner)'}`
              : 'Connect Owner Wallet'}
          </button>
          )}
        </div>
      </header>

      {showcase && <ShowcaseBanner showcase={showcase} />}
      {showcase && <ShowcaseSummary showcase={showcase} />}

      {/* Status Banner */}
      {statusBanner && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 8,
            marginBottom: 16,
            fontSize: 13,
            backgroundColor: statusBanner.kind === 'ok' ? '#064e3b' : '#7f1d1d',
            color: statusBanner.kind === 'ok' ? '#a7f3d0' : '#fecaca',
            border: `1px solid ${statusBanner.kind === 'ok' ? '#059669' : '#dc2626'}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontWeight: 700 }}
          >
            ✕
          </button>
        </div>
      )}

      {!state.firewallOnline && !showcaseMode && (
        <div
          style={{
            ...cardStyle,
            borderColor: '#dc2626',
            backgroundColor: '#1f1215',
            color: '#fca5a5',
            fontSize: 13,
          }}
        >
          <strong data-testid="firewall-offline">{view.connection === 'offline' ? view.error : state.firewallError}</strong>
          <div style={{ marginTop: 4, color: '#e5e7eb' }}>
            The approval and decision lists are not live. If the demo has finished, the firewall has stopped too; to keep it running use{' '}
            <code style={monoStyle}>npm run demo -- --keep-alive</code>. To start it by hand:{' '}
            <code style={monoStyle}>cd firewall &amp;&amp; npm run dev</code>
          </div>
        </div>
      )}

      {/* Section 1: On-Chain Vault & Treasury */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h2 style={{ margin: 0, fontSize: 17, color: '#f9fafb' }}>1. On-Chain Vault (Vault &amp; Treasury)</h2>
          {vault && (
            <span
              style={{
                ...monoStyle,
                fontSize: 12,
                fontWeight: 700,
                padding: '3px 10px',
                borderRadius: 4,
                backgroundColor: vault.paused ? '#7f1d1d' : '#064e3b',
                color: vault.paused ? '#fca5a5' : '#6ee7b7',
              }}
            >
              {vault.paused ? 'PAUSED' : 'ACTIVE'}
            </span>
          )}
        </div>

        {!meta ? (
          <p style={{ margin: 0, fontSize: 13, color: '#9ca3af' }}>
            <code style={monoStyle}>firewall/config/vault.json</code> not found. Run{' '}
            <code style={monoStyle}>cd firewall &amp;&amp; npm run setup:devnet</code> first.
          </p>
        ) : (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: 12,
                marginBottom: 16,
              }}
            >
              <div style={{ backgroundColor: '#0b0f17', padding: 14, borderRadius: 8, border: '1px solid #1f2937' }}>
                <div style={{ fontSize: 12, color: '#9ca3af' }}>Treasury Balance</div>
                <div style={{ ...monoStyle, fontSize: 22, fontWeight: 800, color: '#34d399', marginTop: 4 }}>
                  {vault ? formatSol(vault.treasuryBalanceLamports) : '—'}
                </div>
                <div style={{ ...monoStyle, fontSize: 11, color: '#6b7280', marginTop: 2 }}>
                  {vault ? `${vault.treasuryBalanceLamports} lamports` : state.onChainError ?? 'Loading'}
                </div>
              </div>

              <div style={{ backgroundColor: '#0b0f17', padding: 14, borderRadius: 8, border: '1px solid #1f2937' }}>
                <div style={{ fontSize: 12, color: '#9ca3af' }}>Per-Transaction Limit (per_tx_limit)</div>
                <div style={{ ...monoStyle, fontSize: 20, fontWeight: 700, color: '#f9fafb', marginTop: 4 }}>
                  {formatSol(vault?.perTxLimitLamports ?? meta.perTxLimitLamports)}
                </div>
                <div style={{ ...monoStyle, fontSize: 11, color: '#6b7280', marginTop: 2 }}>
                  Maximum that can leave in one transaction
                </div>
              </div>

              <div style={{ backgroundColor: '#0b0f17', padding: 14, borderRadius: 8, border: '1px solid #1f2937' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#9ca3af' }}>
                  <span>Spent in 24 h (daily limit)</span>
                  <span style={monoStyle}>{spentPct}%</span>
                </div>
                <div style={{ ...monoStyle, fontSize: 16, fontWeight: 700, color: '#f9fafb', marginTop: 4 }}>
                  {formatSol(spentLamports)} / {formatSol(dailyLamports)}
                </div>
                <div
                  style={{
                    height: 6,
                    backgroundColor: '#1f2937',
                    borderRadius: 3,
                    marginTop: 8,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${spentPct}%`,
                      height: '100%',
                      backgroundColor: spentPct >= 90 ? '#ef4444' : '#3b82f6',
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Key Addresses Table */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                gap: 8,
                fontSize: 12,
                backgroundColor: '#0b0f17',
                padding: 12,
                borderRadius: 8,
                border: '1px solid #1f2937',
              }}
            >
              {[
                { label: 'Owner', addr: vault?.owner ?? meta.owner },
                { label: 'Agent', addr: vault?.agent ?? meta.agent },
                { label: 'Firewall Signer (Cosigner)', addr: vault?.firewallSigner ?? meta.firewall },
                { label: 'VaultConfig PDA', addr: meta.vaultConfig },
                { label: 'Treasury PDA', addr: meta.treasury },
                { label: 'Vault Program ID', addr: meta.programId },
              ].map((row) => (
                <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ color: '#9ca3af' }}>{row.label}:</span>
                  <a
                    href={explorerUrl('address', row.addr)}
                    target="_blank"
                    rel="noreferrer"
                    title={row.addr}
                    style={{ ...monoStyle, color: '#60a5fa', textDecoration: 'none' }}
                  >
                    {shortAddress(row.addr, 6)} ↗
                  </a>
                </div>
              ))}
            </div>

            {/* Address Book & On-Chain Allowlist */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 12, fontSize: 12 }}>
              <div>
                <span style={{ color: '#9ca3af' }}>Address Book ({state.addressBook.length}): </span>
                {state.addressBook.length === 0 ? (
                  <span style={{ color: '#6b7280' }}>empty</span>
                ) : (
                  state.addressBook.map((e) => (
                    <span
                      key={e.address}
                      title={e.address}
                      style={{
                        ...monoStyle,
                        display: 'inline-block',
                        backgroundColor: '#1f2937',
                        padding: '2px 8px',
                        borderRadius: 4,
                        marginRight: 6,
                      }}
                    >
                      {e.label}: {shortAddress(e.address, 4)}
                    </span>
                  ))
                )}
              </div>
              <div>
                <span style={{ color: '#9ca3af' }}>
                  On-Chain Allowlist ({vault?.allowlist.length ?? 0}/10):{' '}
                </span>
                {!vault || vault.allowlist.length === 0 ? (
                  <span style={{ color: '#6b7280' }}>empty (every payment needs the cosigner)</span>
                ) : (
                  vault.allowlist.map((a) => (
                    <span key={a} style={{ ...monoStyle, marginRight: 6 }}>
                      {shortAddress(a, 4)}
                    </span>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </section>

      {/* Section 2: Pending Approvals (showcase: the recorded ones, buttons disabled) */}
      {showcase ? (
        <ShowcaseApprovals showcase={showcase} />
      ) : (
      <section
        style={{
          ...cardStyle,
          borderColor: view.connection === 'offline' ? '#dc2626' : liveApprovals.length > 0 ? '#d97706' : '#1f2937',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h2 style={{ margin: 0, fontSize: 17, color: '#f9fafb' }}>
            2. Pending Owner Approvals ({view.connection === 'online' ? liveApprovals.length : '—'} / 3)
          </h2>
          <span style={{ fontSize: 12, color: '#9ca3af' }}>
            Approvals are single-use and expire after 10 minutes
          </span>
        </div>

        {view.connection === 'offline' ? (
          <div
            style={{
              padding: 18,
              textAlign: 'center',
              backgroundColor: '#1f1215',
              border: '1px solid #dc2626',
              borderRadius: 8,
              color: '#fca5a5',
              fontSize: 13,
            }}
          >
            <strong>No firewall connection</strong> — pending approvals cannot be read and no decision can be made right now.
            {view.lastApprovals.length > 0 &&
              ` ${view.lastApprovals.length} approval(s) were pending when the connection was lost (${seenAtText ?? '?'}).`}
          </div>
        ) : liveApprovals.length === 0 ? (
          <div
            style={{
              padding: 18,
              textAlign: 'center',
              backgroundColor: '#0b0f17',
              borderRadius: 8,
              color: '#9ca3af',
              fontSize: 13,
            }}
          >
            No pending approval requests. They appear here when the agent asks to pay an address from an untrusted source
            (forum text, an unknown 402 domain, etc.).
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {liveApprovals.map((item) => {
              const isBusy = busyId === item.approvalId;
              const rejectText = approvalText(item.approvalId, item.intent.to, item.intent.amountLamports, false);
              const showCli = !!openCliBox[item.approvalId];
              return (
                <div
                  key={item.approvalId}
                  style={{
                    backgroundColor: '#0b0f17',
                    border: '1px solid #d97706',
                    borderRadius: 8,
                    padding: 16,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        {decisionBadge('approve')}
                        <span style={{ ...monoStyle, fontSize: 13, fontWeight: 700, color: '#fcd34d' }}>
                          {item.rule}
                        </span>
                        {item.domains.length > 0 && (
                          <span style={{ fontSize: 12, color: '#9ca3af' }}>
                            Domain: <strong style={{ color: '#e5e7eb' }}>{item.domains.join(', ')}</strong>
                          </span>
                        )}
                      </div>
                      <div style={{ ...monoStyle, fontSize: 20, fontWeight: 800, color: '#f9fafb', marginTop: 8 }}>
                        {formatSol(item.intent.amountLamports)} →{' '}
                        <a
                          href={explorerUrl('address', item.intent.to)}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: '#60a5fa', textDecoration: 'none' }}
                        >
                          {item.intent.to} ↗
                        </a>
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', fontSize: 12, color: '#9ca3af' }}>
                      <div style={monoStyle}>ID: {item.approvalId.slice(0, 8)}…</div>
                      <div>Source: {item.intent.sourceRef}</div>
                      {item.notice && <div style={{ color: '#fcd34d', marginTop: 2 }}>{item.notice}</div>}
                    </div>
                  </div>

                  <p style={{ margin: '10px 0', fontSize: 13, color: '#d1d5db' }}>{item.reason}</p>

                  <div
                    style={{
                      ...monoStyle,
                      fontSize: 12,
                      backgroundColor: '#111827',
                      padding: '8px 10px',
                      borderRadius: 6,
                      border: '1px solid #1f2937',
                      color: '#9ca3af',
                      marginBottom: 12,
                      overflowX: 'auto',
                    }}
                  >
                    Message to sign: <span style={{ color: '#e5e7eb' }}>{item.approveText}</span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleWalletDecision(item, true)}
                      style={{
                        ...btnBase,
                        backgroundColor: '#059669',
                        color: '#ffffff',
                        opacity: isBusy ? 0.6 : 1,
                      }}
                    >
                      Approve with Wallet (signMessage)
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleWalletDecision(item, false)}
                      style={{
                        ...btnBase,
                        backgroundColor: '#dc2626',
                        color: '#ffffff',
                        opacity: isBusy ? 0.6 : 1,
                      }}
                    >
                      Reject with Wallet (signMessage)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setOpenCliBox((prev) => ({ ...prev, [item.approvalId]: !prev[item.approvalId] }))
                      }
                      style={{
                        ...btnBase,
                        backgroundColor: 'transparent',
                        color: '#9ca3af',
                        borderColor: '#374151',
                      }}
                    >
                      {showCli ? 'Hide CLI Signature Field' : 'Decide with a CLI Signature (sign-approval)'}
                    </button>
                  </div>

                  {showCli && (
                    <div
                      style={{
                        marginTop: 12,
                        padding: 12,
                        backgroundColor: '#111827',
                        borderRadius: 6,
                        border: '1px solid #374151',
                        fontSize: 12,
                      }}
                    >
                      <div style={{ color: '#9ca3af', marginBottom: 6 }}>
                        If the owner wallet is not in a browser extension, sign in the terminal and paste the output below:
                      </div>
                      <div style={{ ...monoStyle, color: '#6ee7b7', marginBottom: 4 }}>
                        cd firewall &amp;&amp; npm run sign-approval -- {item.approvalId} true
                      </div>
                      <div style={{ ...monoStyle, color: '#fca5a5', marginBottom: 8 }}>
                        cd firewall &amp;&amp; npm run sign-approval -- {item.approvalId} false
                      </div>
                      <div style={{ color: '#6b7280', fontSize: 11, marginBottom: 8 }}>
                        (Reject message: <code style={monoStyle}>{rejectText}</code>)
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <input
                          type="text"
                          placeholder="Paste the base58 Ed25519 signature here…"
                          value={manualSig[item.approvalId] ?? ''}
                          onChange={(e) =>
                            setManualSig((prev) => ({ ...prev, [item.approvalId]: e.target.value }))
                          }
                          style={{
                            ...monoStyle,
                            flex: 1,
                            minWidth: 260,
                            padding: '7px 10px',
                            borderRadius: 6,
                            border: '1px solid #374151',
                            backgroundColor: '#0b0f17',
                            color: '#f9fafb',
                            fontSize: 12,
                          }}
                        />
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleManualDecision(item, true)}
                          style={{ ...btnBase, backgroundColor: '#065f46', color: '#ffffff' }}
                        >
                          Approve with Signature
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleManualDecision(item, false)}
                          style={{ ...btnBase, backgroundColor: '#991b1b', color: '#ffffff' }}
                        >
                          Reject with Signature
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      )}

      {/* Section 3: Owner-Signed User Instruction (not available in showcase mode) */}
      {showcaseMode ? (
        <section style={cardStyle}>
          <h2 style={{ margin: '0 0 6px', fontSize: 17, color: '#f9fafb' }}>3. Owner-Signed User Instruction</h2>
          <p style={{ margin: 0, fontSize: 13, color: '#9ca3af' }}>
            In the real system the owner signs a task here (for example a merchant&apos;s full URL); only signed
            instructions make an address or a 402 domain trusted. Sending instructions is disabled in the recorded run.
          </p>
        </section>
      ) : (
      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h2 style={{ margin: 0, fontSize: 17, color: '#f9fafb' }}>
            3. Send an Owner-Signed User Instruction (POST /user-instruction)
          </h2>
          <button
            type="button"
            onClick={() => setShowCliInstr((v) => !v)}
            style={{
              ...btnBase,
              padding: '4px 10px',
              fontSize: 12,
              backgroundColor: 'transparent',
              color: '#9ca3af',
              borderColor: '#374151',
            }}
          >
            {showCliInstr ? 'Back to Wallet Mode' : 'Paste CLI-signed JSON'}
          </button>
        </div>
        <p style={{ margin: '0 0 12px', fontSize: 13, color: '#9ca3af' }}>
          Only addresses and full <code style={monoStyle}>http(s)://</code> URL domains in instructions signed by the{' '}
          Vault owner are recorded as trusted sources for 402 payments.
        </p>

        {!showCliInstr ? (
          <form onSubmit={handleWalletInstruction} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <input
              type="text"
              value={instrInput}
              onChange={(e) => setInstrInput(e.target.value)}
              placeholder="e.g. Buy RPC access from http://rpc-ucuz.localhost:3000"
              style={{
                flex: 1,
                minWidth: 280,
                padding: '9px 12px',
                borderRadius: 6,
                border: '1px solid #374151',
                backgroundColor: '#0b0f17',
                color: '#f9fafb',
                fontSize: 13,
              }}
            />
            <button
              type="submit"
              disabled={busyId === 'instruct'}
              style={{ ...btnBase, backgroundColor: '#2563eb', color: '#ffffff' }}
            >
              Sign with Wallet and Send
            </button>
          </form>
        ) : (
          <form onSubmit={handleCliInstructionSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ ...monoStyle, fontSize: 12, color: '#6ee7b7' }}>
              cd firewall &amp;&amp; npm run sign-instruction -- &quot;{instrInput}&quot;
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <input
                type="text"
                value={cliInstrJson}
                onChange={(e) => setCliInstrJson(e.target.value)}
                placeholder='{"text":"...","issuedAt":"...","ownerSignature":"..."}'
                style={{
                  ...monoStyle,
                  flex: 1,
                  minWidth: 280,
                  padding: '9px 12px',
                  borderRadius: 6,
                  border: '1px solid #374151',
                  backgroundColor: '#0b0f17',
                  color: '#f9fafb',
                  fontSize: 12,
                }}
              />
              <button
                type="submit"
                disabled={busyId === 'instruct-cli'}
                style={{ ...btnBase, backgroundColor: '#2563eb', color: '#ffffff' }}
              >
                Send Signed JSON
              </button>
            </div>
          </form>
        )}
      </section>

      )}

      {/* Section 4: Decision Log */}
      <section style={cardStyle}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 14,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 17, color: '#f9fafb' }}>
            4. Decision Log and Evidence Trail ({filteredDecisions.length})
          </h2>
          <div style={{ display: 'flex', gap: 6 }}>
            {(['all', 'allow', 'approve', 'deny'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                style={{
                  ...btnBase,
                  padding: '4px 10px',
                  fontSize: 12,
                  backgroundColor: filter === f ? '#2563eb' : '#0b0f17',
                  color: filter === f ? '#ffffff' : '#9ca3af',
                  borderColor: '#374151',
                }}
              >
                {f === 'all' ? 'All' : f.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        {view.connection === 'offline' && !showcaseMode && (
          <div
            style={{
              padding: '10px 14px',
              marginBottom: 10,
              backgroundColor: '#1f1215',
              border: '1px solid #dc2626',
              borderRadius: 8,
              color: '#fca5a5',
              fontSize: 13,
            }}
          >
            <strong>No firewall connection</strong> —{' '}
            {shownDecisions.length > 0
              ? `below are the last decisions seen as of ${seenAtText ?? '?'} (not live; the in-memory log is lost when the firewall stops).`
              : 'the decision log cannot be read. This does not mean "no decisions".'}
          </div>
        )}
        {filteredDecisions.length === 0 ? (
          view.connection === 'offline' && !showcaseMode ? null : (
          <div
            style={{
              padding: 18,
              textAlign: 'center',
              backgroundColor: '#0b0f17',
              borderRadius: 8,
              color: '#9ca3af',
              fontSize: 13,
            }}
          >
            No decisions recorded yet.
          </div>
          )
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {filteredDecisions.map((d) => (
              <div
                key={d.id}
                style={{
                  backgroundColor: '#0b0f17',
                  border: '1px solid #1f2937',
                  borderRadius: 8,
                  padding: 14,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {decisionBadge(d.decision)}
                    <span style={{ ...monoStyle, fontSize: 13, fontWeight: 700, color: '#f9fafb' }}>{d.rule}</span>
                    <span
                      style={{
                        ...monoStyle,
                        fontSize: 11,
                        padding: '1px 6px',
                        borderRadius: 4,
                        backgroundColor: '#1f2937',
                        color: '#9ca3af',
                      }}
                    >
                      {d.endpoint}
                    </span>
                    {d.sources && d.sources.length > 0 && (
                      <span style={{ ...monoStyle, fontSize: 11, color: '#60a5fa' }}>
                        Sources: {d.sources.join(', ')}
                      </span>
                    )}
                  </div>
                  <span style={{ ...monoStyle, fontSize: 11, color: '#6b7280' }}>
                    {new Date(d.at).toLocaleTimeString('en-GB')}
                  </span>
                </div>

                {d.intent && (
                  <div style={{ ...monoStyle, fontSize: 13, color: '#d1d5db', marginTop: 6 }}>
                    {formatSol(d.intent.amountLamports)} →{' '}
                    <a
                      href={explorerUrl('address', d.intent.to)}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#60a5fa', textDecoration: 'none' }}
                    >
                      {d.intent.to} ↗
                    </a>{' '}
                    <span style={{ color: '#6b7280' }}>(cited: {d.intent.sourceRef})</span>
                  </div>
                )}

                <div style={{ fontSize: 13, color: '#9ca3af', marginTop: 6 }}>{d.reason}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
