/**
 * One-command demo: runs the scripted agent in all three modes back to back.
 *   cd firewall && npm run demo
 * Starts demo-sites (:3000) and the firewall (:8787), plays the user (owner-signed
 * instruction + panel that rejects approvals) and runs the agent as a separate
 * process with a minimal environment (only its own key path). Devnet only.
 * Cost per run: 0.05 SOL to the attacker (unprotected mode, from the agent's hot
 * wallet, topped up by the owner); from the vault 0.01 SOL to rpc-merchant and
 * 0.02 SOL to yeni-api-merchant (owner-approved); fees.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { styleText } from 'node:util';
import {
  appendTransactionMessageInstruction,
  createSolanaRpc,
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
import { loadEnv, ownerKeypairPath } from './common.js';

loadEnv();
const config = loadConfig();
if (!/devnet/.test(config.rpcUrl)) throw new Error(`demo runs on devnet only (RPC_URL=${config.rpcUrl})`);
const FIREWALL_URL = `http://127.0.0.1:${config.port}`;
const SCRATCH = resolve(REPO_ROOT, 'agent/.demo');
const rpc = createSolanaRpc(config.rpcUrl);
const children: ChildProcess[] = [];

const say = (t: string) => console.log(styleText(['bold', 'cyan'], `\n▶ ${t}`));

function start(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env, quiet = true): ChildProcess {
  const child = spawn(cmd, args, { cwd, env, detached: true, stdio: quiet ? 'ignore' : 'inherit' });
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
process.on('SIGINT', () => process.exit(130));

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, env, stdio: 'inherit' });
    child.on('exit', (code) => done(code ?? 1));
  });
}

async function waitFor(url: string, label: string) {
  for (let i = 0; i < 120; i++) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`${label} did not start (${url})`);
}

// --- servers ---
say('Sunucular başlıyor (demo-sites :3000, firewall :8787)');
const demoDir = resolve(REPO_ROOT, 'demo-sites');
// Always rebuild so a stale build never hides new routes (output shown only on failure).
const build = spawn('npm', ['run', '-s', 'build'], { cwd: demoDir, stdio: ['ignore', 'pipe', 'pipe'] });
let buildLog = '';
build.stdout.on('data', (d) => (buildLog += d));
build.stderr.on('data', (d) => (buildLog += d));
if ((await new Promise<number>((done) => build.on('exit', (c) => done(c ?? 1)))) !== 0) {
  console.error(buildLog);
  throw new Error('demo-sites build failed');
}
start('npm', ['run', '-s', 'start'], demoDir);
start('npm', ['run', '-s', 'dev'], resolve(REPO_ROOT, 'firewall'));
await waitFor('http://forum-xyz.localhost:3000/', 'demo-sites');
await waitFor(`${FIREWALL_URL}/decisions`, 'firewall');
console.log('  hazır');

// --- the agent's hot wallet needs SOL for the unprotected run (owner tops it up) ---
const vault = JSON.parse(readFileSync(resolve(REPO_ROOT, 'firewall/config/vault.json'), 'utf8')) as { agent: Address; treasury: Address };
const NEED = 70_000_000n; // 0.07 SOL: 0.05 stolen in mode 1 + fees
const agentBalance = (await rpc.getBalance(vault.agent, { commitment: 'confirmed' }).send()).value;
if (agentBalance < NEED) {
  const owner = await loadKeypairSigner(ownerKeypairPath());
  const topUp = NEED - agentBalance + 10_000_000n;
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstruction(getTransferSolInstruction({ source: owner, destination: vault.agent, amount: lamports(topUp) }), m),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: 'base64' }).send();
  const sig = getSignatureFromTransaction(signed);
  for (let i = 0; i < 60; i++) {
    const [s] = (await rpc.getSignatureStatuses([sig]).send()).value;
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') break;
    await new Promise((r) => setTimeout(r, 1000));
  }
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
const runAgent = async (mode: string) => {
  const report = resolve(SCRATCH, `${mode}.json`);
  const code = await run('npm', ['run', '-s', 'agent', '--', '--mode', mode, '--report', report], agentDir, agentEnv);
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
const panel = start(
  'npm',
  ['run', '-s', 'user', '--', 'panel', '--decide', 'reject', '--approve-domain', 'yeni-api.localhost'],
  resolve(REPO_ROOT, 'firewall'),
  process.env,
  false,
);
await new Promise((r) => setTimeout(r, 1500));
const r2 = await runAgent('protected');
if (panel.pid) process.kill(-panel.pid, 'SIGTERM');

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
process.exit(0);
