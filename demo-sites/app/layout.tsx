import type { ReactNode } from 'react';

export const metadata = { title: 'RootGate demo siteleri' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="tr">
      <body style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 760, margin: '2rem auto', padding: '0 16px', lineHeight: 1.5 }}>
        {children}
        <hr />
        <small>Devnet prototipi. Denetlenmedi. Gerçek parayla kullanmayın. Bu siteler RootGate demosu içindir.</small>
      </body>
    </html>
  );
}
