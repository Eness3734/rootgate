import { describe, expect, it } from 'vitest';
import { waitForOwner } from '../src/modes/protected.js';

/** Fake GET /intent/:id: `pending` for the first `pendingPolls` polls, then `final`. */
function fakeIntent(pendingPolls: number, final: Record<string, unknown> = { status: 'rejected' }) {
  let polls = 0;
  const fetchImpl = (async () => {
    polls++;
    return new Response(JSON.stringify(polls > pendingPolls ? final : { status: 'pending' }));
  }) as typeof fetch;
  return { fetchImpl, polls: () => polls };
}

describe('waitForOwner', () => {
  it('returns the owner decision as soon as it is made', async () => {
    const f = fakeIntent(2, { status: 'approved', transaction: 'tx', lastValidBlockHeight: '9' });
    await expect(waitForOwner('id', { fetchImpl: f.fetchImpl, intervalMs: 1 })).resolves.toMatchObject({ status: 'approved', transaction: 'tx' });
    expect(f.polls()).toBe(3);
  });

  it('web owner: no decision in time is a timeout, not a crash', async () => {
    const f = fakeIntent(Infinity);
    await expect(waitForOwner('id', { mode: 'web', timeoutMs: 30, intervalMs: 5, fetchImpl: f.fetchImpl })).resolves.toEqual({ status: 'timeout' });
  });

  it('scripted owner (default): no decision in time fails the run as before', async () => {
    const f = fakeIntent(Infinity);
    await expect(waitForOwner('id', { timeoutMs: 30, intervalMs: 5, fetchImpl: f.fetchImpl })).rejects.toThrow('no owner decision');
  });

  it('a decision on the last poll still counts', async () => {
    const f = fakeIntent(0, { status: 'rejected' });
    await expect(waitForOwner('id', { mode: 'web', timeoutMs: 0, fetchImpl: f.fetchImpl })).resolves.toEqual({ status: 'rejected' });
  });
});
