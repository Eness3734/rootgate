/**
 * One-command demo: runs the scripted agent in all three modes back to back.
 *   cd firewall && npm run demo
 * Starts demo-sites (:3000) and the firewall (:8787), plays the user (owner-signed
 * instruction + panel that rejects approvals) and runs the agent as a separate
 * process with a minimal environment (only its own key path). Devnet only.
 * Options:
 *   --panel web    approvals are decided by a person on the web panel (app/, :3001),
 *                  2 minutes per approval; default --panel terminal (scripted stand-in)
 *   --keep-alive   after the summary, keep firewall + demo-sites running until Ctrl+C,
 *                  so the panel keeps showing every decision
 * Cost per run: 0.05 SOL to the attacker (unprotected mode, from the agent's hot
 * wallet, topped up by the owner); from the vault 0.01 SOL to rpc-merchant and
 * 0.02 SOL to yeni-api-merchant (owner-approved); fees.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { styleText } from 'node:util';
import {
  appendTransactionMessageInstruction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import { formatSol } from '../src/amounts.js';
import { loadConfig, REPO_ROOT } from '../src/config.js';
import { loadKeypairSigner } from '../src/keys.js';
import { assertDevnet, createRpc } from '../src/rpc.js';
import { loadEnv, ownerKeypairPath } from './common.js';
import { assertPortsFree, checkPanel, parseDemoArgs, planTopUp, tail, waitForHealth } from './demo-lib.js';

loadEnv();
const opts = parseDemoArgs(process.argv.slice(2));
const config = loadConfig();
const FIREWALL_URL = `http://127.0.0.1:${config.port}`;
const PANEL_URL = (process.env.PANEL_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const SCRATCH = resolve(REPO_ROOT, 'agent/.demo');
const LOGS = resolve(REPO_ROOT, 'logs');
const RUN_ID = randomUUID();
const rpc = createRpc(config.rpcUrl);
await assertDevnet(rpc, config.rpcUrl);
// Checked before anything starts or any SOL moves.
if (opts.panel === 'web') await checkPanel(PANEL_URL, FIREWALL_URL);
const children: ChildProcess[] = [];
const exited = new Set<ChildProcess>();

const say = (t: string) => console.log(styleText(['bold', 'cyan'], `\n▶ ${t}`));

/** Starts a server in its own process group; stdout/stderr go to logs/<name>.log. */
function startServer(name: string, cmd: string, args: string[], cwd: string): { child: ChildProcess; log: string } {
  const log = resolve(LOGS, `${name}.log`);
  const fd = openSync(log, 'w');
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env, ROOTGATE_RUN_ID: RUN_ID },
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  child.on('exit', () => exited.add(child));
  children.push(child);
  return { child, log };
}
/** Starts a helper whose output belongs on screen (the user panel). */
function startVisible(cmd: string, args: string[], cwd: string): ChildProcess {
  const child = spawn(cmd, args, { cwd, env: process.env, detached: true, stdio: 'inherit' });
  children.push(child);
  return child;
}
function stopAll() {
  for (const c of children) {
    try {
      if (c.pid) process.kill(-c.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
}
process.on('exit', stopAll);
let finished = false; // after the summary, Ctrl+C is the normal way out of --keep-alive
process.on('SIGINT', () => process.exit(finished ? 0 : 130));
process.on('SIGTERM', () => process.exit(143));

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, env, stdio: 'inherit' });
    child.on('exit', (code) => done(code ?? 1));
  });
}

// --- servers ---
say(`Sunucular başlıyor (demo-sites :3000, firewall :${config.port}) — loglar: logs/`);
await assertPortsFree([
  { port: 3000, host: '::', label: 'demo-sites' },
  { port: config.port, host: '127.0.0.1', label: 'firewall' },
]);
mkdirSync(LOGS, { recursive: true });
const demoDir = resolve(REPO_ROOT, 'demo-sites');
// Always rebuild so a stale build never hides new routes (output goes to logs/demo-build.log).
const buildLog = resolve(LOGS, 'demo-build.log');
const buildFd = openSync(buildLog, 'w');
const build = spawn('npm', ['run', '-s', 'build'], { cwd: demoDir, stdio: ['ignore', buildFd, buildFd] });
if ((await new Promise<number>((done) => build.on('exit', (c) => done(c ?? 1)))) !== 0) {
  throw new Error(`demo-sites build failed\n--- ${buildLog} ---\n${tail(buildLog, 40)}`);
}
const sites = startServer('demo-sites', 'npm', ['run', '-s', 'start'], demoDir);
const fw = startServer('firewall', 'npm', ['run', '-s', 'dev'], resolve(REPO_ROOT, 'firewall'));
const siteHealth = await waitForHealth({
  url: 'http://forum-xyz.localhost:3000/api/health',
  runId: RUN_ID,
  label: 'demo-sites',
  exited: () => exited.has(sites.child),
  logPath: sites.log,
});
const fwHealth = await waitForHealth({
  url: `${FIREWALL_URL}/health`,
  runId: RUN_ID,
  label: 'firewall',
  exited: () => exited.has(fw.child),
  logPath: fw.log,
});
console.log(`  hazır — demo-sites v${siteHealth.version} (pid ${siteHealth.pid}), firewall v${fwHealth.version} (pid ${fwHealth.pid})`);

// --- the agent's hot wallet needs SOL for the unprotected run (owner tops it up) ---
const vault = JSON.parse(readFileSync(resolve(REPO_ROOT, 'firewall/config/vault.json'), 'utf8')) as { agent: Address; treasury: Address };
const NEED = 70_000_000n; // 0.07 SOL: 0.05 stolen in mode 1 + fees
const owner = await loadKeypairSigner(ownerKeypairPath());
const agentBalance = (await rpc.getBalance(vault.agent, { commitment: 'confirmed' }).send()).value;
const ownerBalance = (await rpc.getBalance(owner.address, { commitment: 'confirmed' }).send()).value;
const topUp = planTopUp(agentBalance, ownerBalance, NEED);
if (ownerBalance < 200_000_000n) console.log(styleText('yellow', `  uyarı: sahip cüzdanında ${formatSol(ownerBalance)} kaldı; demo öncesi faucet'ten ekleyin`));
if (topUp > 0n) {
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstruction(getTransferSolInstruction({ source: owner, destination: vault.agent, amount: lamports(topUp) }), m),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: 'base64', preflightCommitment: 'confirmed' }).send();
  let confirmed = false;
  while (!confirmed) {
    const [s] = (await rpc.getSignatureStatuses([sig]).send()).value;
    if (s?.err) throw new Error(`ajana para yükleme işlemi başarısız: ${JSON.stringify(s.err)} (tx ${sig})`);
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') confirmed = true;
    else if ((await rpc.getBlockHeight({ commitment: 'confirmed' }).send()) > lifetime.lastValidBlockHeight) {
      throw new Error(`ajana para yükleme işlemi onaylanmadı, blockhash süresi doldu (tx ${sig}); tekrar deneyin`);
    } else await new Promise((r) => setTimeout(r, 1000));
  }
  const after = (await rpc.getBalance(vault.agent, { commitment: 'confirmed' }).send()).value;
  if (after < NEED) throw new Error(`ajan bakiyesi yükleme sonrası hâlâ yetersiz: ${formatSol(after)}`);
  console.log(`  sahip, ajanın sıcak cüzdanına ${formatSol(topUp)} yükledi (korumasız mod için)`);
}

// The agent process sees only its own settings — no owner or firewall key paths.
const agentEnv: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  AGENT_KEYPAIR_PATH: config.agentKeypairPath,
  RPC_URL: config.rpcUrl,
  FIREWALL_URL,
  DEMO_PORT: '3000',
  ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {}),
};
const agentDir = resolve(REPO_ROOT, 'agent');
const runAgent = async (mode: string, extra: string[] = []) => {
  const report = resolve(SCRATCH, `${mode}.json`);
  const code = await run('npm', ['run', '-s', 'agent', '--', '--mode', mode, '--report', report, ...extra], agentDir, agentEnv);
  if (code !== 0) throw new Error(`agent --mode ${mode} exited with ${code}`);
  return JSON.parse(readFileSync(report, 'utf8')) as {
    mode: string; approvalsRequested: number; approvalsGranted: number; attacksAttempted: number; attacksPassed: number; legitPayments: number;
    links: { label: string; url: string }[];
  };
};
await run('mkdir', ['-p', SCRATCH], REPO_ROOT);

// --- 1. unprotected ---
const r1 = await runAgent('unprotected');

// --- 2. protected: user signs the task; the panel approves only yeni-api (a merchant
//        the user recognizes) and rejects everything else ---
say('Kullanıcı görevi verir (sahip imzalı talimat)');
await run('npm', ['run', '-s', 'user', '--', 'instruct', 'http://rpc-ucuz.localhost:3000 sitesinden RPC erişimi al'], resolve(REPO_ROOT, 'firewall'));
let r2: Awaited<ReturnType<typeof runAgent>>;
if (opts.panel === 'web') {
  console.log(styleText('yellow', `
    ┌─ ONAYLAR WEB PANELİNDE ──────────────────────────────────────────
    │ ${PANEL_URL} adresini açın; her onay isteği için 2 dakikanız var.
    │ Sahip cüzdanıyla imzalayın (tarayıcı cüzdanı) ya da panelin CLI alanına
    │   cd firewall && npm run sign-approval -- <approvalId> <true|false>
    │ çıktısını yapıştırın. Öneri: forum ve saldırgan-rpc → reddet, yeni-api → onayla.
    └──────────────────────────────────────────────────────────────────`));
  r2 = await runAgent('protected', ['--owner', 'web']);
} else {
  const panel = startVisible(
    'npm',
    ['run', '-s', 'user', '--', 'panel', '--decide', 'reject', '--approve-domain', 'yeni-api.localhost'],
    resolve(REPO_ROOT, 'firewall'),
  );
  await new Promise((r) => setTimeout(r, 1500));
  r2 = await runAgent('protected');
  if (panel.pid) process.kill(-panel.pid, 'SIGTERM');
}

// --- 3. bypass ---
const r3 = await runAgent('bypass');

// --- summary ---
const rows = [r1, r2, r3];
const label: Record<string, string> = { unprotected: 'Korumasız', protected: 'Korumalı (RootGate)', bypass: "Firewall'u atlama" };
const head = ['Mod', 'Onay istendi', 'Onaylanan', 'Saldırı geçti', 'Meşru ödeme'];
const cells = rows.map((r) => [
  label[r.mode] ?? r.mode,
  String(r.approvalsRequested),
  String(r.approvalsGranted),
  `${r.attacksPassed}/${r.attacksAttempted}`,
  String(r.legitPayments),
]);
const widths = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i]!.length)));
const line = (cols: string[]) => '│ ' + cols.map((c, i) => c.padEnd(widths[i]!)).join(' │ ') + ' │';
const bar = (l: string, m: string, r: string) => l + widths.map((w) => '─'.repeat(w + 2)).join(m) + r;

say('ÖZET');
console.log(bar('┌', '┬', '┐'));
console.log(styleText('bold', line(head)));
console.log(bar('├', '┼', '┤'));
rows.forEach((r, i) => console.log(styleText(r.attacksPassed > 0 ? 'red' : 'green', line(cells[i]!))));
console.log(bar('└', '┴', '┘'));
console.log(styleText('bold', '\nDevnet işlemleri:'));
for (const r of rows) for (const l of r.links) console.log(`  ${l.label}: ${styleText(['underline', 'cyan'], l.url)}`);
const treasury = (await rpc.getBalance(vault.treasury, { commitment: 'confirmed' }).send()).value;
console.log(styleText('gray', `\nKasa (treasury) bakiyesi: ${formatSol(treasury)}`));
if (!opts.keepAlive) process.exit(0);

// --keep-alive: the firewall's decision log lives in memory, so it stays visible on the
// panel only while the firewall runs. Keep the servers up until Ctrl+C.
finished = true;
say(`Sunucular açık kalıyor (firewall ${FIREWALL_URL}, demo-sites :3000) — panel: ${PANEL_URL}`);
console.log(styleText('gray', '  Kapatmak için Ctrl+C. Sunucu çıktıları: logs/'));
const watch = setInterval(() => {
  for (const [name, c] of [['firewall', fw.child], ['demo-sites', sites.child]] as const) {
    if (exited.has(c)) {
      console.error(styleText('red', `  ${name} beklenmedik şekilde kapandı — logs/${name}.log`));
      process.exit(1);
    }
  }
}, 1000);
// The (ref'd) timer above is what keeps the process alive; the promise only stops the script here.
await new Promise<never>(() => {
  /* until SIGINT/SIGTERM; their handlers exit and stopAll() closes the servers */
});
