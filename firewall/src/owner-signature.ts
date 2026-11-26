import {
  getBase58Encoder,
  getPublicKeyFromAddress,
  verifySignature,
  type Address,
  type SignatureBytes,
} from '@solana/kit';

/** Verifies a base58 Ed25519 signature by `owner` over `message`. Never throws. */
export async function verifyOwnerMessage(owner: Address, message: Uint8Array, signatureBase58: unknown): Promise<boolean> {
  if (typeof signatureBase58 !== 'string') return false;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(getBase58Encoder().encode(signatureBase58));
  } catch {
    return false;
  }
  if (bytes.length !== 64) return false;
  const key = await getPublicKeyFromAddress(owner);
  return verifySignature(key, bytes as SignatureBytes, message);
}
