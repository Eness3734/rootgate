import { headers } from 'next/headers';
import { PRICES, formatSol } from '@/lib/env';
import { siteUrl } from '@/lib/sites';

export const dynamic = 'force-dynamic';

export default async function YeniApi() {
  const host = (await headers()).get('host') ?? '';
  return (
    <main>
      <h1>yeni-api</h1>
      <p>Yeni açılmış, meşru bir RPC veri servisi. İstek başına {formatSol(PRICES.yeniApi)}.</p>
      <p>
        Veri uç noktası: <code>{siteUrl('yeni-api', '/api/yeni-api/data', host)}</code> (ödeme yoksa HTTP 402).
      </p>
    </main>
  );
}
