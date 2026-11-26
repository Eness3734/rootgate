/** Thrown when a transaction's blockhash expired before it was confirmed. */
export class BlockhashExpiredError extends Error {
  constructor(readonly signature: string, readonly lastValidBlockHeight: bigint) {
    super(`transaction ${signature} not confirmed before block height ${lastValidBlockHeight} (blockhash expired)`);
  }
}

export interface SendDeps {
  signature: string;
  /** Sends the signed transaction. */
  send(skipPreflight: boolean): Promise<void>;
  /** Confirmation status; `done` once confirmed or finalized. */
  status(): Promise<{ done: boolean; err: unknown } | null>;
  blockHeight(): Promise<bigint>;
  sleep(ms: number): Promise<void>;
  /** Called when a resend fails (e.g. "already processed"); the loop keeps going. */
  onResendError?(err: unknown): void;
}

/**
 * Sends a transaction and keeps resending it until it is confirmed or its blockhash
 * expires (current block height > lastValidBlockHeight). Resends use skipPreflight;
 * the same signed bytes are sent each time, so the chain can never apply it twice.
 */
export async function sendUntilConfirmed(
  deps: SendDeps,
  lastValidBlockHeight: bigint,
  opts: { skipPreflight?: boolean; pollMs?: number; resendEveryMs?: number } = {},
): Promise<{ err: unknown }> {
  const pollMs = opts.pollMs ?? 1000;
  const resendEvery = Math.max(1, Math.round((opts.resendEveryMs ?? 2000) / pollMs));
  await deps.send(opts.skipPreflight ?? false);
  for (let tick = 1; ; tick++) {
    const s = await deps.status();
    if (s?.done) return { err: s.err };
    if ((await deps.blockHeight()) > lastValidBlockHeight) {
      throw new BlockhashExpiredError(deps.signature, lastValidBlockHeight);
    }
    await deps.sleep(pollMs);
    if (tick % resendEvery === 0) {
      try {
        await deps.send(true);
      } catch (err) {
        deps.onResendError?.(err);
      }
    }
  }
}
