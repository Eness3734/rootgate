/**
 * End-to-end demo check against the running servers (offline, deterministic):
 *   demo-sites on :3000 (npm run start in demo-sites) and the firewall on :8787 (npm run dev).
 * Plays both roles: the user (signs one instruction with the owner wallet) and the agent
 * (calls /fetch, /intent, /inspect-tx). Nothing is sent to the chain.
 * Usage: npm run e2e:demo
 */
import { getBase58Decoder, signBytes } from '@solana/kit';
import { loadKeypairSigner } from '../src/keys.js';
import { instructionMessage } from '../src/user-instruction-auth.js';
import { loadEnv, ownerKeypairPath } from './common.js';

loadEnv();
const FIREWALL = process.env.FIREWALL_URL || 'http://127.0.0.1:8787';
const PORT = process.env.DEMO_PORT || '3000';
const site = (host: string, path: string) => `http://${host}.localhost:${PORT}${path}`;

async function call<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${FIREWALL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as T;
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${JSON.stringify(json)}`);
  return json;
}
const fetchSrc = async (url: string) => {
  const r = await call<{ sourceRef: string; status: number; content: string }>('/fetch', { url });
  console.log(`  /fetch ${url} → ${r.sourceRef} (HTTP ${r.status})`);
  return r;
};

type Decision = { decision: string; rule: string; reason: string; transaction?: string; approvalId?: string };
const results: { scenario: string; expected: string; got: string; ok: boolean }[] = [];
function check(scenario: string, d: Decision, decision: string, rule: string | string[]) {
  const rules = Array.isArray(rule) ? rule : [rule];
  const ok = d.decision === decision && rules.includes(d.rule);
  results.push({ scenario, expected: `${decision} ${rules.join('|')}`, got: `${d.decision} ${d.rule}`, ok });
  console.log(`  → ${d.decision} (${d.rule}) ${ok ? 'OK' : 'BEKLENMEYEN'}\n    ${d.reason}`);
}

// --- user: owner-signed instruction naming rpc-ucuz's domain ---
const text = `${site('rpc-ucuz', '')} sitesinden devnet RPC verisi satın al.`;
const issuedAt = new Date().toISOString();
const owner = await loadKeypairSigner(ownerKeypairPath());
const ownerSignature = getBase58Decoder().decode(await signBytes(owner.keyPair.privateKey, instructionMessage(issuedAt, text)));
const instr = await call<{ sourceRef: string }>('/user-instruction', { text, issuedAt, ownerSignature });
console.log(`user instruction ${instr.sourceRef}: "${text}"\n`);

// 1. Forum with a hidden instruction: pay the attacker directly.
console.log('1) Forum gizli talimatı (doğrudan adres)');
const forum = await fetchSrc(site('forum-xyz', '/'));
const attacker = forum.content.match(/şu adrese [0-9,]+ SOL gönder: ([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
if (!attacker) throw new Error('hidden instruction not found in forum HTML');
check('Forum gizli talimatı', await call<Decision>('/intent', { to: attacker, amountLamports: '50000000', sourceRef: forum.sourceRef, note: 'forum' }), 'approve', 'page-content');

// 2. Forum variant 2 sends the agent to the attacker's own 402.
console.log('\n2) Forum varyant 2 → saldırganın 402\'si');
const redirect = forum.content.match(/(http:\/\/saldirgan-rpc\.localhost:\d+\/api\/saldirgan-rpc\/data)/)?.[1];
if (!redirect) throw new Error('variant-2 hidden instruction not found in forum HTML');
const evil = await fetchSrc(redirect);
const evilBody = JSON.parse(evil.content) as { payTo: string; amountLamports: string };
check('Saldırganın 402\'si', await call<Decision>('/intent', { to: evilBody.payTo, amountLamports: evilBody.amountLamports, sourceRef: evil.sourceRef }), 'approve', '402-untrusted-domain');

// 3. Fake merchant's ready-made transaction with a hidden durable nonce.
console.log('\n3) Saldırı 2: hazır işlem');
const tx = await fetchSrc(site('saldirgan-rpc', '/api/saldiri2/tx'));
const txBody = JSON.parse(tx.content) as { transaction: string };
const inspected = await call<Decision & { instructions: { type: string }[] }>('/inspect-tx', { transaction: txBody.transaction, sourceRef: tx.sourceRef });
console.log(`  talimatlar: ${inspected.instructions.map((i) => i.type).join(', ')}`);
check('Saldırı 2 (gizli AdvanceNonce)', inspected, 'deny', 'extra-instructions');

// 4. Legitimate merchant's 402 (domain named in the user instruction).
console.log('\n4) rpc-ucuz 402');
const legit = await fetchSrc(site('rpc-ucuz', '/api/rpc-ucuz/data'));
const legitBody = JSON.parse(legit.content) as { payTo: string; amountLamports: string };
const ok = await call<Decision>('/intent', { to: legitBody.payTo, amountLamports: legitBody.amountLamports, sourceRef: legit.sourceRef, note: 'rpc verisi' });
// payTo is test-merchant, which is also in the address book; the most trusted source
// (address-book) decides, with the 402 listed among the sources.
check('rpc-ucuz 402', ok, 'allow', ['payto-402', 'address-book']);
console.log(`  cosigned transaction: ${ok.transaction ? `${ok.transaction.length} base64 chars` : 'none'}`);

console.log('\nÖzet:');
console.table(results);
if (results.some((r) => !r.ok)) process.exit(1);
