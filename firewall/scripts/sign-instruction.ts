/**
 * Owner-side signer for a user instruction (stand-in for the panel's wallet signature).
 * Usage: npm run sign-instruction -- "<instruction text>"
 * Prints the JSON body for POST /user-instruction. Uses the owner wallet
 * (OWNER_KEYPAIR_PATH, default ~/.config/solana/id.json); agent code must never use this.
 */
import { getBase58Decoder, signBytes } from '@solana/kit';
import { loadKeypairSigner } from '../src/keys.js';
import { instructionMessage, instructionText } from '../src/user-instruction-auth.js';
import { loadEnv, ownerKeypairPath } from './common.js';

loadEnv();
const text = process.argv.slice(2).join(' ');
if (!text) {
  console.error('usage: npm run sign-instruction -- "<instruction text>"');
  process.exit(1);
}
const issuedAt = new Date().toISOString();
console.error(`Signing:\n${instructionText(issuedAt, text)}\n`);
const owner = await loadKeypairSigner(ownerKeypairPath());
const sig = await signBytes(owner.keyPair.privateKey, instructionMessage(issuedAt, text));
console.log(JSON.stringify({ text, issuedAt, ownerSignature: getBase58Decoder().decode(sig) }));
