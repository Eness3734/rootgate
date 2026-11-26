import { describe, expect, it } from 'vitest';
import { BlockhashExpiredError, sendUntilConfirmed, type SendDeps } from '../src/send.js';

/** Fake chain: confirms after `confirmAfterSends` sends; block height grows by 1 per poll. */
function fakeChain(opts: { confirmAfterSends?: number; startHeight?: bigint; err?: unknown; failResends?: boolean; failFirst?: boolean }) {
  const sends: boolean[] = [];
  let height = opts.startHeight ?? 100n;
  const resendErrors: unknown[] = [];
  const deps: SendDeps = {
    signature: 'sig',
    send: async (skipPreflight) => {
      sends.push(skipPreflight);
      if (opts.failFirst && sends.length === 1) throw new Error('preflight failed');
      if (opts.failResends && sends.length > 1) throw new Error('already processed');
    },
    status: async () =>
      opts.confirmAfterSends !== undefined && sends.length >= opts.confirmAfterSends ? { done: true, err: opts.err ?? null } : null,
    blockHeight: async () => height++,
    sleep: async () => {},
    onResendError: (e) => resendErrors.push(e),
  };
  return { deps, sends, resendErrors };
}

describe('sendUntilConfirmed', () => {
  it('confirmed on the first send → returns without resending', async () => {
    const c = fakeChain({ confirmAfterSends: 1 });
    await expect(sendUntilConfirmed(c.deps, 200n)).resolves.toEqual({ err: null });
    expect(c.sends).toEqual([false]);
  });

  it('a dropped transaction is resent (with skipPreflight) until it confirms', async () => {
    const c = fakeChain({ confirmAfterSends: 3 });
    await sendUntilConfirmed(c.deps, 200n, { pollMs: 1000, resendEveryMs: 2000 });
    expect(c.sends).toEqual([false, true, true]);
  });

  it('stops with BlockhashExpiredError once the block height passes lastValidBlockHeight', async () => {
    const c = fakeChain({ startHeight: 100n }); // never confirms
    await expect(sendUntilConfirmed(c.deps, 105n)).rejects.toBeInstanceOf(BlockhashExpiredError);
    expect(c.sends.length).toBeGreaterThan(1);
  });

  it('returns the on-chain error (e.g. CosignRequired) instead of retrying forever', async () => {
    const programError = { InstructionError: [0, { Custom: 6004 }] };
    const c = fakeChain({ confirmAfterSends: 1, err: programError });
    await expect(sendUntilConfirmed(c.deps, 200n, { skipPreflight: true })).resolves.toEqual({ err: programError });
    expect(c.sends).toEqual([true]);
  });

  it('a failing resend does not stop the loop; a failing first send does', async () => {
    const c = fakeChain({ confirmAfterSends: 4, failResends: true });
    await sendUntilConfirmed(c.deps, 200n, { pollMs: 1, resendEveryMs: 1 });
    expect(c.resendErrors.length).toBeGreaterThan(0);

    const first = fakeChain({ failFirst: true });
    await expect(sendUntilConfirmed(first.deps, 200n)).rejects.toThrow('preflight failed');
  });
});
