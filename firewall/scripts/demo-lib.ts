import { createServer } from 'node:net';
import { parseArgs } from 'node:util';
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
      `Port in use: ${busy.join(', ')}. A previous demo or a manually started server may still be running.\n` +
        `To find it: ss -ltnp | grep -E ':(${ports.map((p) => p.port).join('|')}) '  → stop that PID and try again.`,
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
  const logHint = opts.logPath ? `\n--- ${opts.logPath} (last lines) ---\n${tail(opts.logPath)}` : '';
  while (Date.now() < deadline) {
    if (opts.exited()) throw new Error(`${opts.label} exited while starting.${logHint}`);
    try {
      const res = await fetchImpl(opts.url);
      if (res.ok) {
        const h = (await res.json()) as { runId?: string | null; version: string; pid: number };
        if (h.runId === opts.runId) return { version: h.version, pid: h.pid };
        throw new Error(`${opts.label}: another server is answering on the port (runId ${String(h.runId)}, pid ${h.pid}).`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('another server')) throw err;
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, opts.intervalMs ?? 500));
  }
  throw new Error(`${opts.label} was not ready within ${opts.timeoutMs ?? 60_000} ms.${logHint}`);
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
      `Not enough SOL in the owner wallet: it has ${ownerBalance} lamports, but ${topUp + OWNER_FEE_RESERVE} lamports ` +
        `are needed (${topUp} for the agent + fees). Get devnet SOL from faucet.solana.com.`,
    );
  }
  return topUp;
}

export type PanelMode = 'terminal' | 'web';
export interface DemoOptions {
  /** Who answers approvals: the terminal stand-in (default) or a person on the web panel. */
  panel: PanelMode;
  /** Keep firewall + demo-sites running after the summary, until Ctrl+C. */
  keepAlive: boolean;
  /** Write a public record of the run (decisions, approvals, summary, explorer links) to this file. */
  exportPath?: string;
}

/** Parses `npm run demo -- [--panel terminal|web] [--keep-alive] [--export <file>]`. Throws on anything else. */
export function parseDemoArgs(argv: string[]): DemoOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      panel: { type: 'string', default: 'terminal' },
      'keep-alive': { type: 'boolean', default: false },
      export: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.panel !== 'terminal' && values.panel !== 'web') {
    throw new Error(`--panel must be terminal|web (got: ${values.panel})`);
  }
  if (values.export !== undefined && !/\.json$/i.test(values.export)) {
    throw new Error(`--export needs a .json file path (got: ${values.export})`);
  }
  return { panel: values.panel, keepAlive: values['keep-alive'], ...(values.export ? { exportPath: values.export } : {}) };
}

/**
 * Web panel mode: before any SOL is spent, check that the panel answers and that it
 * reads the same firewall the demo is about to start (its FIREWALL_URL).
 */
export async function checkPanel(
  panelUrl: string,
  firewallUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const hint = `Start the panel in another terminal: cd app && npm run dev  (then open ${panelUrl})`;
  let body: { firewallUrl?: string };
  try {
    const res = await fetchImpl(`${panelUrl}/api/state`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = (await res.json()) as { firewallUrl?: string };
  } catch (err) {
    throw new Error(`--panel web: the panel is not responding at ${panelUrl} (${(err as Error).message}).\n${hint}`);
  }
  const want = new URL(firewallUrl).origin;
  if (body.firewallUrl === undefined) {
    throw new Error(`--panel web: ${panelUrl} does not look like the RootGate panel, or it is an old version (no firewallUrl).\n${hint}`);
  }
  if (body.firewallUrl !== want) {
    throw new Error(
      `--panel web: the panel is watching the firewall at ${body.firewallUrl}, but the demo will use ${want}. ` +
        `Restart the panel with FIREWALL_URL=${want}.`,
    );
  }
}
