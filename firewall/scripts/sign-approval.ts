/**
 * Owner-side approval signer (stand-in for the panel's wallet signature).
 * Usage: npm run sign-approval -- <approvalId> <true|false>
 *
 * Looks up the pending approval on the firewall, prints the exact text being
 * signed (recipient + amount), then signs it with the owner's wallet
 * (OWNER_KEYPAIR_PATH, default ~/.config/solana/id.json).
 * This is an owner tool: agent code must never import it or read the owner wallet.
 */
import { getBase58Decoder, signBytes, type Address } from '@solana/kit';
import { formatSol } from '../src/amounts.js';
import { approvalMessage, approvalText } from '../src/approvals.js';
import { loadConfig } from '../src/config.js';
import { loadKeypairSigner } from '../src/keys.js';
import { loadEnv, ownerKeypairPath } from './common.js';

loadEnv();
const [id, flag] = process.argv.slice(2);
if (!id || (flag !== 'true' && flag !== 'false')) {
  console.error('usage: npm run sign-approval -- <approvalId> <true|false>');
  process.exit(1);
}
const approved = flag === 'true';
const base = process.env.FIREWALL_URL || `http://127.0.0.1:${loadConfig().port}`;
const pending = (await (await fetch(`${base}/approvals`)).json()) as {
  approvalId: string;
  intent: { to: Address; amountLamports: string; sourceRef: string };
  reason: string;
}[];
const entry = pending.find((p) => p.approvalId === id);
if (!entry) {
  console.error(`No pending approval ${id} (used or expired).`);
  process.exit(1);
}
const amount = BigInt(entry.intent.amountLamports);
console.error(`Recipient: ${entry.intent.to}`);
console.error(`Amount:    ${formatSol(amount)} (${amount} lamports)`);
console.error(`Reason:    ${entry.reason}`);
console.error(`Signing:   ${approvalText(id, entry.intent.to, amount, approved)}`);

const owner = await loadKeypairSigner(ownerKeypairPath());
const sig = await signBytes(owner.keyPair.privateKey, approvalMessage(id, entry.intent.to, amount, approved));
console.log(getBase58Decoder().decode(sig));
