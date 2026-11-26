/**
 * Signs an approval as the vault owner (stand-in for the panel's wallet signature).
 * Usage: npm run sign-approval -- <approvalId> <true|false>
 * Prints only the signature (a signature is not secret).
 */
import { getBase58Decoder, signBytes } from '@solana/kit';
import { approvalMessage } from '../src/approvals.js';
import { loadKeypairSigner } from '../src/keys.js';
import { loadEnv, ownerKeypairPath } from './common.js';

loadEnv();
const [id, flag] = process.argv.slice(2);
if (!id || (flag !== 'true' && flag !== 'false')) {
  console.error('usage: npm run sign-approval -- <approvalId> <true|false>');
  process.exit(1);
}
const owner = await loadKeypairSigner(ownerKeypairPath());
const signature = getBase58Decoder().decode(await signBytes(owner.keyPair.privateKey, approvalMessage(id, flag === 'true')));
console.log(signature);
