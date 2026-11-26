import { createServer } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';

/** True if nothing is listening on host:port (we can bind it ourselves). */
export function isPortFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

/** Throws a clear message listing every busy port. */
export async function assertPortsFree(ports: { port: number; host: string; label: string }[]): Promise<void> {
  const busy: string[] = [];
  for (const p of ports) if (!(await isPortFree(p.port, p.host))) busy.push(`${p.port} (${p.label})`);
  if (busy.length) {
    throw new Error(
      `Port dolu: ${busy.join(', ')}. Önceki bir demo ya da elle başlatılmış bir sunucu açık kalmış olabilir.\n` +
        `Bulmak için: ss -ltnp | grep -E ':(${ports.map((p) => p.port).join('|')}) '  → ilgili PID'yi kapatıp tekrar deneyin.`,
    );
  }
}

/** Last lines of a log file, for error messages. */
export function tail(path: string, lines = 15): string {
  if (!existsSync(path)) return '(log yok)';
  return readFileSync(path, 'utf8').trimEnd().split('\n').slice(-lines).join('\n');
}

/**
 * Waits until `url` (a /health endpoint) answers with our runId. Fails fast if the
 * child process exits, or if a different server (another runId) answers on the port.
 */
export async function waitForHealth(opts: {
  url: string;
  runId: string;
  label: string;
  exited: () => boolean;
  logPath?: string;
  timeoutMs?: number;
  intervalMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ version: string; pid: number }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
  const logHint = opts.logPath ? `\n--- ${opts.logPath} (son satırlar) ---\n${tail(opts.logPath)}` : '';
  while (Date.now() < deadline) {
    if (opts.exited()) throw new Error(`${opts.label} başlarken kapandı.${logHint}`);
    try {
      const res = await fetchImpl(opts.url);
      if (res.ok) {
        const h = (await res.json()) as { runId?: string | null; version: string; pid: number };
        if (h.runId === opts.runId) return { version: h.version, pid: h.pid };
        throw new Error(`${opts.label}: portta başka bir sunucu yanıt veriyor (runId ${String(h.runId)}, pid ${h.pid}).`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('başka bir sunucu')) throw err;
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, opts.intervalMs ?? 500));
  }
  throw new Error(`${opts.label} ${opts.timeoutMs ?? 60_000} ms içinde hazır olmadı.${logHint}`);
}

const SOL = 1_000_000_000n;
/** Fee headroom the owner must keep on top of the top-up. */
export const OWNER_FEE_RESERVE = SOL / 100n; // 0.01 SOL

/**
 * How much the owner must send the agent so it holds `need`, and whether the owner
 * can afford it. Throws with a clear message if not.
 */
export function planTopUp(agentBalance: bigint, ownerBalance: bigint, need: bigint): bigint {
  if (agentBalance >= need) return 0n;
  const topUp = need - agentBalance + SOL / 100n;
  if (ownerBalance < topUp + OWNER_FEE_RESERVE) {
    throw new Error(
      `Sahip cüzdanında yeterli SOL yok: ${ownerBalance} lamport var, ajana ${topUp} + ücretler için ` +
        `${topUp + OWNER_FEE_RESERVE} lamport gerekli. faucet.solana.com'dan devnet SOL alın.`,
    );
  }
  return topUp;
}
