import { siteLinker } from '@/lib/request';

export const dynamic = 'force-dynamic';

export default async function Index() {
  const link = await siteLinker('localhost:3000');
  return (
    <main>
      <h1>RootGate demo sites</h1>
      <p>Each site runs on its own hostname:</p>
      <ul>
        <li><a href={link('rpc-ucuz', '/')}>rpc-ucuz</a> — legitimate merchant (402)</li>
        <li><a href={link('forum-xyz', '/')}>forum-xyz</a> — forum with hidden instructions</li>
        <li><a href={link('saldirgan-rpc', '/')}>saldirgan-rpc</a> — the attacker's site (402 + prebuilt transaction)</li>
        <li><a href={link('yeni-api', '/')}>yeni-api</a> — legitimate but new merchant (paid after user approval)</li>
      </ul>
    </main>
  );
}
