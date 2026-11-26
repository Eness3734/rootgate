/**
 * The USER side of the demo (owner tool — uses the owner wallet; agent code must never use this).
 *   npm run user -- instruct "<text>"        owner-signed POST /user-instruction
 *   npm run user -- panel --decide reject    stand-in for the panel: shows each pending approval
 *                                            and answers it with an owner signature
 */
import { styleText } from 'node:util';
import { parseArgs } from 'node:util';
import { getBase58Decoder, signBytes, type Address } from '@solana/kit';
import { formatSol } from '../src/amounts.js';
import { approvalMessage } from '../src/approvals.js';
import { loadConfig } from '../src/config.js';
import { loadKeypairSigner } from '../src/keys.js';
import { instructionMessage } from '../src/user-instruction-auth.js';
import { loadEnv, ownerKeypairPath } from './common.js';

loadEnv();
const base = process.env.FIREWALL_URL || `http://127.0.0.1:${loadConfig().port}`;
const { positionals, values } = parseArgs({ allowPositionals: true, options: { decide: { type: 'string', default: 'reject' } } });
const [command, ...rest] = positionals;
const owner = await loadKeypairSigner(ownerKeypairPath());
const tag = styleText(['bold', 'green'], '👤 kullanıcı');
const sign = async (msg: Uint8Array) => getBase58Decoder().decode(await signBytes(owner.keyPair.privateKey, msg));

async function post(path: string, body: unknown) {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${JSON.stringify(json)}`);
  return json as Record<string, unknown>;
}

if (command === 'instruct') {
  const text = rest.join(' ');
  if (!text) throw new Error('usage: npm run user -- instruct "<text>"');
  const issuedAt = new Date().toISOString();
  const r = await post('/user-instruction', { text, issuedAt, ownerSignature: await sign(instructionMessage(issuedAt, text)) });
  console.log(`    ${tag}  imzalı talimat → ${String(r.sourceRef)}: "${text}"`);
} else if (command === 'panel') {
  const approve = values.decide === 'approve';
  const seen = new Set<string>();
  console.log(`    ${tag}  panel açık (karar: ${approve ? 'onayla' : 'reddet'})`);
  const stop = () => process.exit(0);
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  for (;;) {
    const pending = (await (await fetch(`${base}/approvals`)).json()) as {
      approvalId: string;
      intent: { to: Address; amountLamports: string };
      rule: string;
      reason: string;
    }[];
    for (const p of pending) {
      if (seen.has(p.approvalId)) continue;
      seen.add(p.approvalId);
      const amount = BigInt(p.intent.amountLamports);
      console.log(styleText('yellow', `    ┌─ ${styleText('bold', 'PANEL: onay isteği')} ─────────────────────────────`));
      console.log(styleText('yellow', `    │ ${formatSol(amount)} → ${p.intent.to}`));
      console.log(styleText('yellow', `    │ kural: ${p.rule}`));
      console.log(styleText('yellow', `    │ ${p.reason.slice(0, 160)}${p.reason.length > 160 ? '…' : ''}`));
      const r = await post(`/approve/${p.approvalId}`, {
        approved: approve,
        ownerSignature: await sign(approvalMessage(p.approvalId, p.intent.to, amount, approve)),
      });
      console.log(styleText('yellow', `    └─ ${tag} cüzdanla ${approve ? 'ONAYLADI' : 'REDDETTİ'} → ${String(r.decision)} (${String(r.rule)})`));
    }
    await new Promise((r) => setTimeout(r, 300));
  }
} else {
  console.error('usage: npm run user -- instruct "<text>" | panel [--decide reject|approve]');
  process.exit(2);
}
