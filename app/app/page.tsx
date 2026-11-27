import { loadPanelState } from '@/lib/server-state';
import { PanelClient } from './panel-client';

export const dynamic = 'force-dynamic';

export default async function PanelPage() {
  const initial = await loadPanelState();
  return <PanelClient initial={initial} />;
}
