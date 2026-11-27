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
  // Last lists seen while the firewall was reachable; shown (marked stale) after it stops.
  const [snapshot, setSnapshot] = useState<FirewallSnapshot | null>(() => nextSnapshot(null, initial));
  const inFlight = useRef(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [walletAddress, setWalletAddress] = useState<Address | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // User instruction form state
  const [instrInput, setInstrInput] = useState('http://rpc-ucuz.localhost:3000 sitesinden RPC erişimi al');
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
      setState((prev) => panelUnreachable(prev, (err as Error).message || 'bağlantı yok'));
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [autoRefresh, refresh]);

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
            ? `Cüzdan bağlandı (${addr}), ancak Vault sahibi (${ownerAddress}) ile eşleşmiyor.`
            : `Sahip cüzdanı bağlandı: ${addr}`,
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
      text: `${approved ? 'Onaylandı' : 'Reddedildi'} (${body.rule ?? ''}): ${body.reason ?? ''}`,
    });
    await refresh();
  }

  async function handleWalletDecision(item: PendingApprovalView, approved: boolean) {
    setStatusBanner(null);
    setBusyId(item.approvalId);
    try {
      const provider = detectBrowserWallet();
      if (!provider) {
        throw new Error('Tarayıcı cüzdanı bulunamadı. Cüzdan eklentisi kurun ya da aşağıdaki CLI imzası alanını kullanın.');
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
      setStatusBanner({ kind: 'err', text: 'Lütfen base58 imzayı girin.' });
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
        throw new Error('Tarayıcı cüzdanı bulunamadı. Cüzdan bağlayın ya da "CLI İmzalı JSON Yapıştır" seçeneğini kullanın.');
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
        text: `İmzalı kullanıcı talimatı kaydedildi (${body.sourceRef}): "${text}"`,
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
        text: `İmzalı kullanıcı talimatı kaydedildi (${body.sourceRef}): "${parsed.text}"`,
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
  const shownDecisions = view.connection === 'online' ? view.decisions : view.lastDecisions;
  const liveApprovals = view.connection === 'online' ? view.approvals : [];
  const filteredDecisions =
    filter === 'all' ? shownDecisions : shownDecisions.filter((d) => d.decision === filter);
  const seenAtText = view.connection === 'offline' && view.lastSeenAt
    ? new Date(view.lastSeenAt).toLocaleTimeString('tr-TR')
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
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800, color: '#f9fafb' }}>RootGate Kontrol Paneli</h1>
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
                backgroundColor: state.firewallOnline ? '#064e3b' : '#7f1d1d',
                color: state.firewallOnline ? '#6ee7b7' : '#fca5a5',
              }}
            >
              {state.firewallOnline ? 'FIREWALL ÇEVRİMİÇİ' : 'FIREWALL BAĞLANTISI YOK'}
            </span>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#9ca3af' }}>
            Deterministik ödeme güvenlik duvarı · &ldquo;Bu adres nereden geldi?&rdquo;
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <label style={{ fontSize: 13, color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            Canlı yenile (2sn)
          </label>
          <button
            type="button"
            onClick={refresh}
            style={{ ...btnBase, backgroundColor: '#1f2937', color: '#e5e7eb', borderColor: '#374151' }}
          >
            Yenile
          </button>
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
              ? `Cüzdan: ${shortAddress(walletAddress)}${walletMatchesOwner ? ' (Sahip)' : ' (Farklı)'}`
              : 'Sahip Cüzdanını Bağla'}
          </button>
        </div>
      </header>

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

      {!state.firewallOnline && (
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
            Onay ve karar listeleri canlı değil. Demo bittiyse firewall da kapanmıştır; açık tutmak için{' '}
            <code style={monoStyle}>npm run demo -- --keep-alive</code>. Elle başlatmak için:{' '}
            <code style={monoStyle}>cd firewall &amp;&amp; npm run dev</code>
          </div>
        </div>
      )}

      {/* Section 1: On-Chain Vault & Treasury */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h2 style={{ margin: 0, fontSize: 17, color: '#f9fafb' }}>1. Zincir Üstü Kasa (Vault &amp; Treasury)</h2>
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
              {vault.paused ? 'DURAKLATILDI (PAUSED)' : 'AKTİF'}
            </span>
          )}
        </div>

        {!meta ? (
          <p style={{ margin: 0, fontSize: 13, color: '#9ca3af' }}>
            <code style={monoStyle}>firewall/config/vault.json</code> bulunamadı. Önce{' '}
            <code style={monoStyle}>cd firewall &amp;&amp; npm run setup:devnet</code> çalıştırın.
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
                <div style={{ fontSize: 12, color: '#9ca3af' }}>Kasa (Treasury) Bakiyesi</div>
                <div style={{ ...monoStyle, fontSize: 22, fontWeight: 800, color: '#34d399', marginTop: 4 }}>
                  {vault ? formatSol(vault.treasuryBalanceLamports) : '—'}
                </div>
                <div style={{ ...monoStyle, fontSize: 11, color: '#6b7280', marginTop: 2 }}>
                  {vault ? `${vault.treasuryBalanceLamports} lamport` : state.onChainError ?? 'Yükleniyor'}
                </div>
              </div>

              <div style={{ backgroundColor: '#0b0f17', padding: 14, borderRadius: 8, border: '1px solid #1f2937' }}>
                <div style={{ fontSize: 12, color: '#9ca3af' }}>İşlem Başı Limit (per_tx_limit)</div>
                <div style={{ ...monoStyle, fontSize: 20, fontWeight: 700, color: '#f9fafb', marginTop: 4 }}>
                  {formatSol(vault?.perTxLimitLamports ?? meta.perTxLimitLamports)}
                </div>
                <div style={{ ...monoStyle, fontSize: 11, color: '#6b7280', marginTop: 2 }}>
                  Tek işlemde çıkabilecek üst sınır
                </div>
              </div>

              <div style={{ backgroundColor: '#0b0f17', padding: 14, borderRadius: 8, border: '1px solid #1f2937' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#9ca3af' }}>
                  <span>24s Günlük Harcama</span>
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
                { label: 'Sahip (Owner)', addr: vault?.owner ?? meta.owner },
                { label: 'Ajan (Agent)', addr: vault?.agent ?? meta.agent },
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
                <span style={{ color: '#9ca3af' }}>Adres Defteri ({state.addressBook.length}): </span>
                {state.addressBook.length === 0 ? (
                  <span style={{ color: '#6b7280' }}>boş</span>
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
                  Zincir Üstü Allowlist ({vault?.allowlist.length ?? 0}/10):{' '}
                </span>
                {!vault || vault.allowlist.length === 0 ? (
                  <span style={{ color: '#6b7280' }}>boş (her ödeme cosigner gerektirir)</span>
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

      {/* Section 2: Pending Approvals */}
      <section
        style={{
          ...cardStyle,
          borderColor: view.connection === 'offline' ? '#dc2626' : liveApprovals.length > 0 ? '#d97706' : '#1f2937',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h2 style={{ margin: 0, fontSize: 17, color: '#f9fafb' }}>
            2. Bekleyen Sahip Onayları ({view.connection === 'online' ? liveApprovals.length : '—'} / 3)
          </h2>
          <span style={{ fontSize: 12, color: '#9ca3af' }}>
            Onaylar tek kullanımlıktır ve 10 dakikada düşer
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
            <strong>Firewall bağlantısı yok</strong> — bekleyen onaylar okunamıyor ve şu an karar verilemez.
            {view.lastApprovals.length > 0 &&
              ` Bağlantı koptuğunda ${view.lastApprovals.length} onay bekliyordu (${seenAtText ?? '?'}).`}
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
            Şu anda bekleyen onay isteği yok. Ajan güvenilmeyen bir kaynaktan (forum metni, tanınmayan 402 domain&apos;i vb.)
            ödeme istediğinde buraya düşer.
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
                      <div>Kaynak: {item.intent.sourceRef}</div>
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
                    İmzalanacak mesaj: <span style={{ color: '#e5e7eb' }}>{item.approveText}</span>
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
                      Cüzdanla Onayla (signMessage)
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
                      Cüzdanla Reddet (signMessage)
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
                      {showCli ? 'CLI İmzası Alanını Gizle' : 'CLI İmzası ile Karar Ver (sign-approval)'}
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
                        Sahip cüzdanı tarayıcı eklentisinde yoksa terminalde imzalayıp çıktıyı aşağıya yapıştırın:
                      </div>
                      <div style={{ ...monoStyle, color: '#6ee7b7', marginBottom: 4 }}>
                        cd firewall &amp;&amp; npm run sign-approval -- {item.approvalId} true
                      </div>
                      <div style={{ ...monoStyle, color: '#fca5a5', marginBottom: 8 }}>
                        cd firewall &amp;&amp; npm run sign-approval -- {item.approvalId} false
                      </div>
                      <div style={{ color: '#6b7280', fontSize: 11, marginBottom: 8 }}>
                        (Red mesajı: <code style={monoStyle}>{rejectText}</code>)
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <input
                          type="text"
                          placeholder="Base58 Ed25519 imzasını buraya yapıştırın…"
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
                          İmzayla Onayla
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleManualDecision(item, false)}
                          style={{ ...btnBase, backgroundColor: '#991b1b', color: '#ffffff' }}
                        >
                          İmzayla Reddet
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

      {/* Section 3: Owner-Signed User Instruction */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h2 style={{ margin: 0, fontSize: 17, color: '#f9fafb' }}>
            3. Sahip İmzalı Kullanıcı Talimatı Gönder (POST /user-instruction)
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
            {showCliInstr ? 'Cüzdan Moduna Dön' : 'CLI İmzalı JSON Yapıştır'}
          </button>
        </div>
        <p style={{ margin: '0 0 12px', fontSize: 13, color: '#9ca3af' }}>
          Yalnızca Vault sahibinin imzaladığı talimatlardaki adresler ve tam <code style={monoStyle}>http(s)://</code>{' '}
          URL domain&apos;leri 402 ödemeleri için güvenilir kaynak olarak kaydedilir.
        </p>

        {!showCliInstr ? (
          <form onSubmit={handleWalletInstruction} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <input
              type="text"
              value={instrInput}
              onChange={(e) => setInstrInput(e.target.value)}
              placeholder="Örn: http://rpc-ucuz.localhost:3000 sitesinden RPC erişimi al"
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
              Cüzdanla İmzala ve Gönder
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
                İmzalı JSON Gönder
              </button>
            </div>
          </form>
        )}
      </section>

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
            4. Karar Günlüğü ve Kanıt Zinciri ({filteredDecisions.length})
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
                {f === 'all' ? 'Tümü' : f.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        {view.connection === 'offline' && (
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
            <strong>Firewall bağlantısı yok</strong> —{' '}
            {shownDecisions.length > 0
              ? `aşağıdakiler ${seenAtText ?? '?'} itibarıyla son görülen kararlar (canlı değil; firewall kapanınca bellekteki günlük silinir).`
              : 'karar günlüğü okunamıyor. Bu, "hiç karar yok" demek değildir.'}
          </div>
        )}
        {filteredDecisions.length === 0 ? (
          view.connection === 'offline' ? null : (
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
            Henüz kayıtlı karar yok.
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
                        Kaynak: {d.sources.join(', ')}
                      </span>
                    )}
                  </div>
                  <span style={{ ...monoStyle, fontSize: 11, color: '#6b7280' }}>
                    {new Date(d.at).toLocaleTimeString('tr-TR')}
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
                    <span style={{ color: '#6b7280' }}>(bildirilen: {d.intent.sourceRef})</span>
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
