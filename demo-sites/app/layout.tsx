import type { ReactNode } from 'react';

export const metadata = { title: 'RootGate demo sites' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 760, margin: '2rem auto', padding: '0 16px', lineHeight: 1.5 }}>
        {children}
        <hr />
        <small>Devnet prototype. Not audited. Do not use with real money. These sites exist only for the RootGate demo.</small>
      </body>
    </html>
  );
}
