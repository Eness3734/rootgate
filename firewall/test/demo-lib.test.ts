import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { assertPortsFree, isPortFree, planTopUp, waitForHealth } from '../scripts/demo-lib.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

function listen(handler: RequestListener = (_q, s) => void s.end('ok')): Promise<number> {
  return new Promise((resolve) => {
    const srv = createServer(handler);
    servers.push(srv);
    srv.listen(0, '127.0.0.1', () => resolve((srv.address() as { port: number }).port));
  });
}
const health =
  (runId: string | null): RequestListener =>
  (_q, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ runId, version: '0.1.0', pid: 42 }));
  };

describe('ports', () => {
  it('detects a busy port and names it in a clear error', async () => {
    const port = await listen();
    expect(await isPortFree(port, '127.0.0.1')).toBe(false);
    await expect(assertPortsFree([{ port, host: '127.0.0.1', label: 'firewall' }])).rejects.toThrow(
      new RegExp(`Port dolu: ${port} \\(firewall\\)`),
    );
  });

  it('a free port passes', async () => {
    const port = await listen();
    await new Promise((r) => servers.pop()!.close(r));
    expect(await isPortFree(port, '127.0.0.1')).toBe(true);
  });
});

describe('waitForHealth', () => {
  it('returns once /health answers with our runId', async () => {
    const port = await listen(health('run-1'));
    await expect(
      waitForHealth({ url: `http://127.0.0.1:${port}/health`, runId: 'run-1', label: 'fw', exited: () => false, intervalMs: 10 }),
    ).resolves.toEqual({ version: '0.1.0', pid: 42 });
  });

  it('refuses a stale server from another run on the same port', async () => {
    const port = await listen(health('old-run'));
    await expect(
      waitForHealth({ url: `http://127.0.0.1:${port}/health`, runId: 'run-1', label: 'fw', exited: () => false, intervalMs: 10 }),
    ).rejects.toThrow(/başka bir sunucu/);
  });

  it('fails fast if the child process exits', async () => {
    await expect(
      waitForHealth({ url: 'http://127.0.0.1:9/health', runId: 'x', label: 'fw', exited: () => true, intervalMs: 10 }),
    ).rejects.toThrow(/başlarken kapandı/);
  });

  it('times out with a clear message', async () => {
    await expect(
      waitForHealth({ url: 'http://127.0.0.1:9/health', runId: 'x', label: 'fw', exited: () => false, timeoutMs: 50, intervalMs: 10 }),
    ).rejects.toThrow(/hazır olmadı/);
  });
});

describe('planTopUp (owner → agent hot wallet)', () => {
  const SOL = 1_000_000_000n;
  it('no top-up when the agent already has enough', () => {
    expect(planTopUp(SOL, 0n, SOL / 10n)).toBe(0n);
  });
  it('tops up the shortfall plus a little headroom', () => {
    expect(planTopUp(SOL / 100n, 5n * SOL, (SOL * 7n) / 100n)).toBe((SOL * 7n) / 100n);
  });
  it('stops with a clear message if the owner cannot afford it', () => {
    expect(() => planTopUp(0n, SOL / 100n, (SOL * 7n) / 100n)).toThrow(/Sahip cüzdanında yeterli SOL yok/);
  });
});
