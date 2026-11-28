'use client';

import React from 'react';
import { explorerUrl, formatSol, type ShowcaseView } from '@/lib/types';

const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL || 'https://github.com/Eness3734/rootgate#readme';

const card: React.CSSProperties = {
  backgroundColor: '#111827',
  border: '1px solid #1f2937',
  borderRadius: 10,
  padding: 18,
  marginBottom: 18,
};
const mono: React.CSSProperties = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' };
const cell: React.CSSProperties = { padding: '6px 10px', borderBottom: '1px solid #1f2937', textAlign: 'left' };

/** "28 November 2026", in UTC so every visitor sees the same date. */
export function recordedDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function ShowcaseBanner({ showcase }: { showcase: ShowcaseView }) {
  return (
    <div
      data-testid="showcase-banner"
      style={{
        ...card,
        borderColor: '#3b82f6',
        backgroundColor: '#0f1b33',
        color: '#bfdbfe',
        fontSize: 14,
      }}
    >
      Recorded run of the real demo on Solana devnet ({recordedDate(showcase.recordedAt)}). Every transaction links to the
      explorer. To run the full system, see the{' '}
      <a href={REPO_URL} target="_blank" rel="noreferrer" style={{ color: '#93c5fd' }}>
        GitHub README
      </a>
      .
    </div>
  );
}

export function ShowcaseSummary({ showcase }: { showcase: ShowcaseView }) {
  return (
    <section style={card}>
      <h2 style={{ margin: '0 0 12px', fontSize: 17, color: '#f9fafb' }}>Run Summary</h2>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%', minWidth: 520 }}>
          <thead>
            <tr style={{ color: '#9ca3af' }}>
              <th style={cell}>Mode</th>
              <th style={cell}>Approvals requested</th>
              <th style={cell}>Granted</th>
              <th style={cell}>Attacks passed</th>
              <th style={cell}>Legit payments</th>
            </tr>
          </thead>
          <tbody>
            {showcase.summary.map((r) => (
              <tr key={r.mode} style={{ color: r.attacksPassed > 0 ? '#fca5a5' : '#6ee7b7' }}>
                <td style={cell}>{r.label}</td>
                <td style={{ ...cell, ...mono }}>{r.approvalsRequested}</td>
                <td style={{ ...cell, ...mono }}>{r.approvalsGranted}</td>
                <td style={{ ...cell, ...mono }}>
                  {r.attacksPassed}/{r.attacksAttempted}
                </td>
                <td style={{ ...cell, ...mono }}>{r.legitPayments}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 style={{ margin: '16px 0 8px', fontSize: 14, color: '#f9fafb' }}>Devnet transactions</h3>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
        {showcase.transactions.map((t) => (
          <li key={t.url} style={{ marginBottom: 4 }}>
            <span style={{ color: '#d1d5db' }}>{t.label}: </span>
            <a href={t.url} target="_blank" rel="noreferrer" style={{ ...mono, color: '#60a5fa', wordBreak: 'break-all' }}>
              {t.url.split('/tx/')[1]?.split('?')[0]?.slice(0, 16)}… ↗
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

const OUTCOME: Record<ShowcaseView['approvals'][number]['outcome'], { text: string; color: string }> = {
  approved: { text: 'OWNER APPROVED', color: '#6ee7b7' },
  rejected: { text: 'OWNER REJECTED', color: '#fca5a5' },
  undecided: { text: 'NO OWNER DECISION', color: '#9ca3af' },
};

export function ShowcaseApprovals({ showcase }: { showcase: ShowcaseView }) {
  return (
    <section style={card}>
      <h2 style={{ margin: '0 0 6px', fontSize: 17, color: '#f9fafb' }}>
        2. Owner Approvals in This Run ({showcase.approvals.length})
      </h2>
      <p style={{ margin: '0 0 12px', fontSize: 12, color: '#9ca3af' }}>
        In the real system the owner decides here with a wallet signature. Buttons are disabled in the recorded run.
      </p>
      {showcase.approvals.length === 0 ? (
        <div style={{ fontSize: 13, color: '#9ca3af' }}>No approvals were requested in this run.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {showcase.approvals.map((a) => (
            <div
              key={a.approvalId}
              style={{ backgroundColor: '#0b0f17', border: '1px solid #374151', borderRadius: 8, padding: 14 }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span style={{ ...mono, fontSize: 13, fontWeight: 700, color: '#fcd34d' }}>{a.rule}</span>
                <span style={{ ...mono, fontSize: 12, fontWeight: 700, color: OUTCOME[a.outcome].color }}>
                  {OUTCOME[a.outcome].text}
                </span>
              </div>
              <div style={{ ...mono, fontSize: 16, fontWeight: 800, color: '#f9fafb', marginTop: 6, wordBreak: 'break-all' }}>
                {formatSol(a.intent.amountLamports)} →{' '}
                <a
                  href={explorerUrl('address', a.intent.to)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: '#60a5fa', textDecoration: 'none' }}
                >
                  {a.intent.to} ↗
                </a>
              </div>
              <p style={{ margin: '8px 0', fontSize: 13, color: '#d1d5db' }}>{a.reason}</p>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {['Approve with Wallet', 'Reject with Wallet'].map((label) => (
                  <button
                    key={label}
                    type="button"
                    disabled
                    title="Disabled in the recorded run"
                    style={{
                      padding: '8px 14px',
                      borderRadius: 6,
                      border: '1px solid #374151',
                      backgroundColor: '#1f2937',
                      color: '#6b7280',
                      fontWeight: 600,
                      fontSize: 13,
                      cursor: 'not-allowed',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
