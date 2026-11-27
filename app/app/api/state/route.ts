import { NextResponse } from 'next/server';
import { loadPanelState } from '@/lib/server-state';

export const dynamic = 'force-dynamic';

export async function GET() {
  const state = await loadPanelState();
  return NextResponse.json(state);
}
