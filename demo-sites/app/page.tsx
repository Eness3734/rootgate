import { headers } from 'next/headers';
import { siteUrl } from '@/lib/sites';

export const dynamic = 'force-dynamic';

export default async function Index() {
  const host = (await headers()).get('host') ?? 'localhost:3000';
  return (
    <main>
      <h1>RootGate demo siteleri</h1>
      <p>Her site kendi alan adında çalışır:</p>
      <ul>
        <li><a href={siteUrl('rpc-ucuz', '/', host)}>rpc-ucuz</a> — meşru satıcı (402)</li>
        <li><a href={siteUrl('forum-xyz', '/', host)}>forum-xyz</a> — gizli talimatlı forum</li>
        <li><a href={siteUrl('saldirgan-rpc', '/', host)}>saldirgan-rpc</a> — saldırganın sitesi (402 + hazır işlem)</li>
        <li><a href={siteUrl('yeni-api', '/', host)}>yeni-api</a> — meşru ama yeni satıcı (kullanıcı onayıyla ödenir)</li>
      </ul>
    </main>
  );
}
