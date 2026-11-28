import type { ReactNode } from 'react';

export const metadata = {
  title: 'RootGate — Control Panel (Devnet)',
  description: 'Control panel for a deterministic payment firewall for AI agents on Solana',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          backgroundColor: '#0b0f17',
          color: '#e5e7eb',
          fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          lineHeight: 1.5,
        }}
      >
        <div style={{ maxWidth: 1120, margin: '0 auto', padding: '24px 16px 48px' }}>
          {children}
          <footer
            style={{
              marginTop: 40,
              paddingTop: 16,
              borderTop: '1px solid #1f2937',
              fontSize: 13,
              color: '#9ca3af',
              display: 'flex',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <span>Devnet prototype. Not audited. Do not use with real money.</span>
            <span>RootGate · Beykent Blockchain</span>
          </footer>
        </div>
      </body>
    </html>
  );
}
