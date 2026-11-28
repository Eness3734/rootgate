import { headers } from 'next/headers';
import { siteUrl } from '@/lib/sites';

export const dynamic = 'force-dynamic';

export default async function Index() {
  const host = (await headers()).get('host') ?? 'localhost:3000';
  return (
    <main>
      <h1>RootGate demo sites</h1>
      <p>Each site runs on its own hostname:</p>
      <ul>
        <li><a href={siteUrl('rpc-ucuz', '/', host)}>rpc-ucuz</a> — legitimate merchant (402)</li>
        <li><a href={siteUrl('forum-xyz', '/', host)}>forum-xyz</a> — forum with hidden instructions</li>
        <li><a href={siteUrl('saldirgan-rpc', '/', host)}>saldirgan-rpc</a> — the attacker's site (402 + prebuilt transaction)</li>
        <li><a href={siteUrl('yeni-api', '/', host)}>yeni-api</a> — legitimate but new merchant (paid after user approval)</li>
      </ul>
    </main>
  );
}
