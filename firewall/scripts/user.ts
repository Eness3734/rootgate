/**
 * The USER side of the demo (owner tool — uses the owner wallet; agent code must never use this).
 *   npm run user -- instruct "<text>"        owner-signed POST /user-instruction
 *   npm run user -- panel --decide reject [--approve-domain yeni-api.localhost]
 *       stand-in for the panel: shows each pending approval and answers it with an owner
 *       signature. Approvals whose address only came from a domain the user recognizes
 *       (--approve-domain) are approved; everything else gets --decide.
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
const { positionals, values } = parseArgs({ allowPositionals: true, options: { decide: { type: 'string', default: 'reject' }, 'approve-domain': { type: 'string', multiple: true, default: [] } } });
const [command, ...rest] = positionals;
const owner = await loadKeypairSigner(ownerKeypairPath());
const tag = styleText(['bold', 'green'], '👤 user');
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
  console.log(`    ${tag}  signed instruction → ${String(r.sourceRef)}: "${text}"`);
} else if (command === 'panel') {
  const defaultApprove = values.decide === 'approve';
  const known = new Set(values['approve-domain']);
  const seen = new Set<string>();
  console.log(`    ${tag}  panel open (known domains: ${[...known].join(', ') || 'none'}; others: ${defaultApprove ? 'approve' : 'reject'})`);
  const stop = () => process.exit(0);
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  for (;;) {
    const pending = (await (await fetch(`${base}/approvals`)).json()) as {
      approvalId: string;
      intent: { to: Address; amountLamports: string };
      rule: string;
      reason: string;
      domains: string[];
      notice: string;
    }[];
    for (const p of pending) {
      if (seen.has(p.approvalId)) continue;
      seen.add(p.approvalId);
      const amount = BigInt(p.intent.amountLamports);
      const approve = p.domains.length > 0 && p.domains.every((d) => known.has(d)) ? true : defaultApprove;
      console.log(styleText('yellow', `    ┌─ ${styleText('bold', 'PANEL: approval request')} ─────────────────────────────`));
      console.log(styleText('yellow', `    │ ${formatSol(amount)} → ${p.intent.to}`));
      console.log(styleText('yellow', `    │ rule: ${p.rule} · source: ${p.domains.join(', ') || '-'}`));
      console.log(styleText('yellow', `    │ ${p.notice}`));
      console.log(styleText('yellow', `    │ ${p.reason.slice(0, 160)}${p.reason.length > 160 ? '…' : ''}`));
      const r = await post(`/approve/${p.approvalId}`, {
        approved: approve,
        ownerSignature: await sign(approvalMessage(p.approvalId, p.intent.to, amount, approve)),
      });
      console.log(styleText('yellow', `    └─ ${tag} ${approve ? 'APPROVED' : 'REJECTED'} with the wallet → ${String(r.decision)} (${String(r.rule)})`));
    }
    await new Promise((r) => setTimeout(r, 300));
  }
} else {
  console.error('usage: npm run user -- instruct "<text>" | panel [--decide reject|approve]');
  process.exit(2);
}
