import { NextResponse } from 'next/server';
import { forwardApprove } from '@/lib/server-state';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const payload: unknown = await request.json();
    const { status, body } = await forwardApprove(payload);
    return NextResponse.json(body, { status });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || 'Could not forward the approval' }, { status: 502 });
  }
}
